// The `ez` MCP server for agy, served over MCP Streamable HTTP on loopback.
// agy 1.5.27 advertises only http MCP (see .ezcoder/plans/agy-probe.md), so the
// daemon hosts one listener and each agy session gets its own bearer token.
import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { CLAUDE_CODE_MCP_SERVER } from "../claude-code/tool-bridge.js";
import type { JsonRpcMessage, McpTransport, ToolBridge } from "../claude-code/tool-bridge.js";
import type { AgyMcpServer } from "./acp-client.js";

const MAX_BODY_BYTES = 8 * 1024 * 1024;
const PATH = "/mcp";

export interface AgyMcpEndpoint {
  /** The `mcpServers` entry for `session/new` and `session/load`. */
  server: AgyMcpServer;
  close(): void;
}

class HttpTransport implements McpTransport {
  onmessage?: (message: JsonRpcMessage) => void;
  onclose?: () => void;
  onerror?: (error: Error) => void;
  private readonly waiting = new Map<string | number, (message: JsonRpcMessage) => void>();
  private closed = false;

  async start(): Promise<void> {}

  async send(message: JsonRpcMessage): Promise<void> {
    // Replies only: there is no GET stream for server-initiated messages.
    if (message.id === undefined || message.id === null || message.method) return;
    const resolve = this.waiting.get(message.id);
    this.waiting.delete(message.id);
    resolve?.(message);
  }

  /** Deliver one client message; resolves with the reply for a request, else undefined. */
  deliver(message: JsonRpcMessage, gone: AbortSignal): Promise<JsonRpcMessage | undefined> {
    const { id, method } = message;
    if (this.closed) return Promise.resolve(undefined);
    if (id === undefined || id === null || !method) {
      this.onmessage?.(message);
      return Promise.resolve(undefined);
    }
    return new Promise((resolve) => {
      this.waiting.set(id, resolve);
      const cancel = () => {
        if (!this.waiting.delete(id)) return;
        this.onmessage?.({
          jsonrpc: "2.0",
          method: "notifications/cancelled",
          params: { requestId: id },
        });
        resolve(undefined);
      };
      if (gone.aborted) cancel();
      else gone.addEventListener("abort", cancel, { once: true });
      this.onmessage?.(message);
    });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const resolve of this.waiting.values()) resolve({ jsonrpc: "2.0" });
    this.waiting.clear();
    this.onclose?.();
  }
}

interface Registration {
  bridge: ToolBridge;
  sessions: Map<string, HttpTransport>;
}

const registrations = new Map<string, Registration>();
let listening: Promise<number> | undefined;

const tokenKey = (token: string) => crypto.createHash("sha256").update(token).digest("hex");

function bearer(req: http.IncomingMessage): Registration | undefined {
  const match = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? "");
  return match ? registrations.get(tokenKey(match[1])) : undefined;
}

function reply(res: http.ServerResponse, status: number, body?: unknown, headers = {}): void {
  if (res.headersSent || res.destroyed) return;
  res.writeHead(status, {
    ...headers,
    ...(body === undefined ? {} : { "content-type": "application/json" }),
  });
  res.end(body === undefined ? undefined : JSON.stringify(body));
}

function readBody(req: http.IncomingMessage): Promise<string | undefined> {
  return new Promise((resolve) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        resolve(undefined);
        req.destroy();
      } else chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", () => resolve(undefined));
  });
}

async function handle(req: http.IncomingMessage, res: http.ServerResponse, port: number) {
  // Loopback only, and never a browser page: no Origin, and a loopback Host (DNS rebinding).
  const host = req.headers.host ?? "";
  if (
    req.headers.origin !== undefined ||
    (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) ||
    new URL(req.url ?? "/", "http://127.0.0.1").pathname !== PATH
  ) {
    reply(res, 403, { error: "forbidden" });
    return;
  }
  const registration = bearer(req);
  if (!registration) {
    reply(res, 401, { error: "unauthorized" });
    return;
  }
  const sessionHeader = req.headers["mcp-session-id"];
  const sessionId = typeof sessionHeader === "string" ? sessionHeader : undefined;
  if (req.method === "DELETE") {
    if (sessionId) {
      void registration.sessions.get(sessionId)?.close();
      registration.sessions.delete(sessionId);
    }
    reply(res, 200);
    return;
  }
  if (req.method !== "POST") {
    reply(res, 405, undefined, { allow: "POST, DELETE" });
    return;
  }
  const raw = await readBody(req);
  let parsed: unknown;
  try {
    parsed = raw === undefined ? undefined : JSON.parse(raw);
  } catch {
    parsed = undefined;
  }
  const batch = Array.isArray(parsed);
  const messages = (batch ? parsed : [parsed]) as JsonRpcMessage[];
  if (
    parsed === undefined ||
    messages.length === 0 ||
    messages.some((m) => !m || typeof m !== "object" || m.jsonrpc !== "2.0")
  ) {
    reply(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
    return;
  }

  let transport = sessionId ? registration.sessions.get(sessionId) : undefined;
  let newSession: string | undefined;
  if (!transport) {
    if (sessionId && !messages.some((m) => m.method === "initialize")) {
      reply(res, 404, { error: "unknown MCP session" });
      return;
    }
    // A client that never sends the header shares one session per token.
    transport = sessionId ? undefined : registration.sessions.get("");
    if (!transport) {
      transport = new HttpTransport();
      newSession = messages.some((m) => m.method === "initialize") ? crypto.randomUUID() : "";
      registration.sessions.set(newSession, transport);
      await registration.bridge.connect(transport);
    }
  }

  const gone = new AbortController();
  res.on("close", () => {
    if (!res.writableFinished) gone.abort();
  });
  const replies = (
    await Promise.all(messages.map((message) => transport.deliver(message, gone.signal)))
  ).filter((m): m is JsonRpcMessage => m !== undefined && (m.result !== undefined || !!m.error));
  const headers = newSession ? { "mcp-session-id": newSession } : {};
  if (replies.length === 0) reply(res, 202, undefined, headers);
  else reply(res, 200, batch ? replies : replies[0], headers);
}

function listen(): Promise<number> {
  listening ??= new Promise<number>((resolve, reject) => {
    let port = 0;
    const server = http.createServer((req, res) => {
      handle(req, res, port).catch(() => reply(res, 500, { error: "internal error" }));
    });
    // Tool calls can run for many minutes; only the request upload is timed.
    server.timeout = 0;
    server.keepAliveTimeout = 60_000;
    server.once("error", (error) => {
      listening = undefined;
      reject(error);
    });
    server.listen(0, "127.0.0.1", () => {
      port = (server.address() as AddressInfo).port;
      server.unref();
      resolve(port);
    });
  });
  return listening;
}

/** Serve `bridge` to one agy session; the token in the returned entry is its only key. */
export async function serveAgyMcp(bridge: ToolBridge): Promise<AgyMcpEndpoint> {
  const port = await listen();
  const token = crypto.randomBytes(32).toString("base64url");
  const key = tokenKey(token);
  const registration: Registration = { bridge, sessions: new Map() };
  registrations.set(key, registration);
  return {
    server: {
      type: "http",
      name: CLAUDE_CODE_MCP_SERVER,
      url: `http://127.0.0.1:${port}${PATH}`,
      headers: [{ name: "Authorization", value: `Bearer ${token}` }],
    },
    close() {
      if (registrations.get(key) !== registration) return;
      registrations.delete(key);
      for (const transport of registration.sessions.values()) void transport.close();
      registration.sessions.clear();
    },
  };
}
