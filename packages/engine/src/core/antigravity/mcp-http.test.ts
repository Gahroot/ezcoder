import http from "node:http";
import type { AgentTool } from "@prestyj/agent";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createToolBridge } from "../claude-code/tool-bridge.js";
import { serveAgyMcp } from "./mcp-http.js";

const echo: AgentTool = {
  name: "echo",
  description: "Echo text",
  parameters: z.object({ text: z.string() }),
  execute: (args) => (args as { text: string }).text,
};

let slowAborted = false;
const slow: AgentTool = {
  name: "slow",
  description: "Waits until aborted",
  parameters: z.object({}),
  execute: (_args, ctx) =>
    new Promise<string>((resolve) => {
      ctx.signal.addEventListener(
        "abort",
        () => {
          slowAborted = true;
          resolve("aborted");
        },
        { once: true },
      );
    }),
};

async function endpoint(tools: AgentTool[] = [echo]) {
  const bridge = createToolBridge({ tools, onEvent: () => {}, relistWaitMs: 0 });
  return serveAgyMcp(bridge);
}

function auth(server: { headers: { name: string; value: string }[] }) {
  return Object.fromEntries(server.headers.map((h) => [h.name, h.value]));
}

async function rpc(
  url: string,
  headers: Record<string, string>,
  body: unknown,
): Promise<{ status: number; session: string | null; body: unknown }> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await res.text();
  return {
    status: res.status,
    session: res.headers.get("mcp-session-id"),
    body: text ? JSON.parse(text) : undefined,
  };
}

/** A raw request, for headers fetch won't let us set (Host). */
function raw(url: string, headers: Record<string, string>, body = "{}"): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: "POST", headers }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on("error", reject);
    req.end(body);
  });
}

const init = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-06-18", capabilities: {} },
};

describe("serveAgyMcp", () => {
  it("serves the bridge on loopback with a bearer token", async () => {
    const ez = await endpoint();
    expect(ez.server).toMatchObject({ type: "http", name: "ez" });
    expect(ez.server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    const headers = auth(ez.server);

    const first = await rpc(ez.server.url, headers, init);
    expect(first.status).toBe(200);
    expect(first.session).toBeTruthy();
    expect(first.body).toMatchObject({ id: 1, result: { capabilities: { tools: {} } } });

    const session = { ...headers, "mcp-session-id": first.session! };
    const note = await rpc(ez.server.url, session, {
      jsonrpc: "2.0",
      method: "notifications/initialized",
    });
    expect(note.status).toBe(202);

    const list = await rpc(ez.server.url, session, { jsonrpc: "2.0", id: 2, method: "tools/list" });
    expect((list.body as { result: { tools: { name: string }[] } }).result.tools).toEqual([
      expect.objectContaining({ name: "echo" }),
    ]);

    const call = await rpc(ez.server.url, session, [
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "echo", arguments: { text: "hi" } },
      },
      { jsonrpc: "2.0", id: 4, method: "ping" },
    ]);
    expect(call.body).toEqual([
      { jsonrpc: "2.0", id: 3, result: { content: [{ type: "text", text: "hi" }] } },
      { jsonrpc: "2.0", id: 4, result: {} },
    ]);
    ez.close();
  });

  it("rejects a missing or wrong token, and a token from another session", async () => {
    const a = await endpoint();
    const b = await endpoint();
    expect(a.server.url).toBe(b.server.url);
    expect((await rpc(a.server.url, {}, init)).status).toBe(401);
    expect((await rpc(a.server.url, { Authorization: "Bearer nope" }, init)).status).toBe(401);

    const opened = await rpc(a.server.url, auth(a.server), init);
    const crossed = await rpc(
      b.server.url,
      { ...auth(b.server), "mcp-session-id": opened.session! },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
    );
    expect(crossed.status).toBe(404);
    a.close();
    b.close();
  });

  it("refuses browsers, foreign hosts, other paths and oversized bodies", async () => {
    const ez = await endpoint();
    const headers = auth(ez.server);
    const url = new URL(ez.server.url);
    expect(
      (await rpc(ez.server.url, { ...headers, Origin: "https://evil.test" }, init)).status,
    ).toBe(403);
    expect(await raw(ez.server.url, { ...headers, Host: `evil.test:${url.port}` })).toBe(403);
    expect((await rpc(`${url.origin}/other`, headers, init)).status).toBe(403);
    expect((await rpc(ez.server.url, headers, "not json")).status).toBe(400);
    const big = JSON.stringify({ ...init, pad: "x".repeat(9 * 1024 * 1024) });
    const status = await raw(ez.server.url, { ...headers, Host: url.host }, big).catch(() => 0);
    expect([0, 400]).toContain(status);
    const get = await fetch(ez.server.url, { headers });
    expect(get.status).toBe(405);
    ez.close();
  });

  it("stops accepting the token once closed", async () => {
    const ez = await endpoint();
    const headers = auth(ez.server);
    expect((await rpc(ez.server.url, headers, init)).status).toBe(200);
    ez.close();
    expect((await rpc(ez.server.url, headers, init)).status).toBe(401);
  });

  it("aborts the tool when the client disconnects mid-call", async () => {
    const ez = await endpoint([slow]);
    const headers = auth(ez.server);
    const opened = await rpc(ez.server.url, headers, init);
    const controller = new AbortController();
    const pending = fetch(ez.server.url, {
      method: "POST",
      signal: controller.signal,
      headers: {
        "content-type": "application/json",
        ...headers,
        "mcp-session-id": opened.session!,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 9,
        method: "tools/call",
        params: { name: "slow", arguments: {} },
      }),
    }).catch((error: Error) => error.name);
    await new Promise((resolve) => setTimeout(resolve, 100));
    controller.abort();
    expect(await pending).toBe("AbortError");
    await expect.poll(() => slowAborted).toBe(true);
    // The session still answers after the cancelled call.
    const ping = await rpc(
      ez.server.url,
      { ...headers, "mcp-session-id": opened.session! },
      {
        jsonrpc: "2.0",
        id: 10,
        method: "ping",
      },
    );
    expect(ping.body).toEqual({ jsonrpc: "2.0", id: 10, result: {} });
    ez.close();
  });
});
