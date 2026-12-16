import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import http from "node:http";
import https from "node:https";
import { z } from "zod";
import { workbenchOrigin } from "./run.js";
import type { JsonSchema } from "./expect.js";

/** Workbench Protocol v2 controller: attested catalog and action calls over one keep-alive agent. */

export const WORKBENCH_BASE_PATH = "/.well-known/ez-workbench";
const LABEL = "ez-workbench:v2";
const MAX_RESPONSE = 2 * 1024 * 1024;
const CALL_MS = 30_000;

// One keep-alive agent per process; idle sockets are unref'd by Node, so CLIs still exit.
const agents = {
  http: new http.Agent({ keepAlive: true, maxSockets: 8 }),
  https: new https.Agent({ keepAlive: true, maxSockets: 8 }),
};

const actionInfo = z.object({
  name: z.string().min(1).max(100),
  kind: z.enum(["query", "command"]),
  description: z.string().max(2000),
  input: z.record(z.string(), z.json()),
  output: z.record(z.string(), z.json()).optional(),
  auth: z.enum(["session", "none"]),
  tags: z.array(z.string().max(100)).max(32).optional(),
});
const catalogBody = z.object({
  protocol: z.literal(2),
  app: z.string().max(200),
  actions: z.array(actionInfo).max(500),
});
const errorBody = z.object({
  ok: z.literal(false),
  error: z.object({
    code: z.string().max(40),
    message: z.string().max(4000),
    issues: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
  }),
  diagnostics: z.object({ durationMs: z.number() }).partial().loose().optional(),
});
const okBody = z.object({
  ok: z.literal(true),
  output: z.unknown(),
  events: z.array(z.unknown()).optional(),
  diagnostics: z
    .object({ durationMs: z.number().optional(), logs: z.array(z.string()).optional() })
    .optional(),
});

export type ActionInfo = z.infer<typeof actionInfo> & { input: JsonSchema };
export interface AppCatalog {
  protocol: 2;
  app: string;
  actions: ActionInfo[];
  /** Stable hash of the action list, for drift and caching. */
  hash: string;
}

export type WorkbenchFailureCode =
  | "validation"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "internal"
  | "sandbox"
  | "attestation"
  | "unreachable"
  | "protocol";

export class WorkbenchCallError extends Error {
  constructor(
    readonly code: WorkbenchFailureCode,
    message: string,
  ) {
    super(message);
    this.name = "WorkbenchCallError";
  }
}

/** Refuses production and missing/short keys before any request leaves this machine. */
export function workbenchSandboxKey(env: NodeJS.ProcessEnv = process.env): string {
  if (env.NODE_ENV === "production")
    throw new WorkbenchCallError("sandbox", "Workbench app actions are disabled in production.");
  const key = env.EZ_WORKBENCH_SANDBOX_KEY;
  if (!key || key.length < 32)
    throw new WorkbenchCallError(
      "sandbox",
      "Set the same ephemeral EZ_WORKBENCH_SANDBOX_KEY (32+ characters) for the dev server and Workbench.",
    );
  return key;
}

const sign = (key: string, message: string) => createHmac("sha256", key).update(message).digest();

interface RawResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  text: string;
}

function send(
  url: URL,
  method: "GET" | "POST",
  headers: Record<string, string>,
  body: string | undefined,
  signal: AbortSignal,
): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const transport = url.protocol === "https:" ? https : http;
    const req = transport.request(
      url,
      {
        method,
        headers: {
          ...headers,
          ...(body === undefined
            ? {}
            : {
                "content-type": "application/json",
                "content-length": String(Buffer.byteLength(body)),
              }),
        },
        agent: url.protocol === "https:" ? agents.https : agents.http,
        signal,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (chunk: Buffer) => {
          size += chunk.byteLength;
          if (size > MAX_RESPONSE) {
            res.destroy();
            reject(new WorkbenchCallError("protocol", "Workbench response is larger than 2 MiB."));
            return;
          }
          chunks.push(chunk);
        });
        res.on("error", reject);
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            text: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      },
    );
    req.on("error", (error) =>
      reject(
        signal.aborted
          ? error
          : new WorkbenchCallError(
              "unreachable",
              `Could not reach ${url.origin} (${(error as NodeJS.ErrnoException).code ?? error.message}). Start the dev server and pass its listening origin.`,
            ),
      ),
    );
    req.end(body);
  });
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** One attested exchange: a fresh challenge, the client proof, and the app's sandbox signature. */
async function attested(
  origin: string,
  method: "GET" | "POST",
  pathname: string,
  options: { headers?: Record<string, string>; body?: string; signal?: AbortSignal },
): Promise<RawResponse> {
  const key = workbenchSandboxKey();
  const challenge = randomBytes(24).toString("hex");
  const url = new URL(pathname, origin);
  url.searchParams.set("challenge", challenge);
  const signal = AbortSignal.any([
    ...(options.signal ? [options.signal] : []),
    AbortSignal.timeout(CALL_MS),
  ]);
  const response = await send(
    url,
    method,
    {
      ...options.headers,
      "x-ez-workbench-client": sign(key, `${LABEL}:client:${challenge}`).toString("hex"),
    },
    options.body,
    signal,
  );
  const proof = response.headers["x-ez-workbench-sandbox"];
  if (
    typeof proof !== "string" ||
    !/^[0-9a-f]{64}$/.test(proof) ||
    !timingSafeEqual(Buffer.from(proof, "hex"), sign(key, `${LABEL}:${challenge}`))
  ) {
    const detail = errorBody.safeParse(parseJson(response.text));
    const reason = detail.success
      ? ` The app said: ${detail.data.error.message}`
      : response.status === 404
        ? " No Workbench runtime answered (HTTP 404): run `ezcoder-workbench adopt`, or the server runs with NODE_ENV=production."
        : ` HTTP ${response.status}.`;
    throw new WorkbenchCallError(
      "attestation",
      `Refused: ${origin} did not attest an EZ Workbench v2 sandbox with this key.${reason}`,
    );
  }
  return response;
}

function catalogHash(actions: ActionInfo[]): string {
  const sorted = [...actions].sort((a, b) => a.name.localeCompare(b.name));
  return createHash("sha256").update(stableJson(sorted)).digest("hex").slice(0, 16);
}

export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${stableJson((value as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  return JSON.stringify(value) ?? "null";
}

const catalogCache = new Map<string, { etag?: string; catalog: AppCatalog }>();

/** Live catalog, cached per process and revalidated with the app's ETag. */
export async function fetchAppCatalog(
  url: string,
  options: { signal?: AbortSignal } = {},
): Promise<AppCatalog> {
  const origin = workbenchOrigin(url);
  const cached = catalogCache.get(origin);
  const response = await attested(origin, "GET", WORKBENCH_BASE_PATH, {
    signal: options.signal,
    headers: cached?.etag ? { "if-none-match": cached.etag } : {},
  });
  if (response.status === 304 && cached) return cached.catalog;
  const parsed = catalogBody.safeParse(parseJson(response.text));
  if (response.status !== 200 || !parsed.success)
    throw new WorkbenchCallError(
      "protocol",
      `The Workbench catalog at ${origin} is not Protocol v2 (HTTP ${response.status}).`,
    );
  const actions = parsed.data.actions as ActionInfo[];
  const catalog: AppCatalog = {
    protocol: 2,
    app: parsed.data.app,
    actions,
    hash: catalogHash(actions),
  };
  const etag = response.headers.etag;
  catalogCache.set(origin, { ...(typeof etag === "string" && { etag }), catalog });
  return catalog;
}

export function clearAppCatalogCache(): void {
  catalogCache.clear();
}

export interface StoredCookie {
  value: string;
  /** Epoch ms; absent for session cookies. */
  expires?: number;
}

/** Minimal cookie jar for one loopback dev origin. */
export class CookieJar {
  cookies: Record<string, StoredCookie>;
  authorization?: string;
  constructor(cookies: Record<string, StoredCookie> = {}, authorization?: string) {
    this.cookies = { ...cookies };
    if (authorization) this.authorization = authorization;
  }
  header(now = Date.now()): string | undefined {
    const live = Object.entries(this.cookies).filter(([, c]) => !c.expires || c.expires > now);
    return live.length ? live.map(([name, c]) => `${name}=${c.value}`).join("; ") : undefined;
  }
  apply(setCookies: string[], now = Date.now()): void {
    for (const line of setCookies) {
      const [pair, ...attributes] = line.split(";");
      const eq = pair?.indexOf("=") ?? -1;
      if (!pair || eq <= 0) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      let expires: number | undefined;
      for (const attribute of attributes) {
        const [rawKey, ...rest] = attribute.split("=");
        const key = rawKey?.trim().toLowerCase();
        const attrValue = rest.join("=").trim();
        if (key === "max-age" && /^-?\d+$/.test(attrValue))
          expires = now + Number(attrValue) * 1000;
        else if (key === "expires" && expires === undefined) {
          const at = Date.parse(attrValue);
          if (!Number.isNaN(at)) expires = at;
        }
      }
      if (expires !== undefined && expires <= now) delete this.cookies[name];
      else this.cookies[name] = { value, ...(expires !== undefined && { expires }) };
    }
  }
  get size(): number {
    return Object.keys(this.cookies).length;
  }
}

export interface CallOutcome {
  ok: boolean;
  status: number;
  output?: unknown;
  error?: { code: string; message: string; issues?: Array<{ path: string; message: string }> };
  events?: unknown[];
  diagnostics?: { durationMs?: number; logs?: string[] };
  durationMs: number;
}

/** POST one action. Set-Cookie from the app updates `jar`. Throws only for transport/attestation. */
export async function callAppAction(
  url: string,
  name: string,
  input: unknown,
  options: { jar?: CookieJar; signal?: AbortSignal } = {},
): Promise<CallOutcome> {
  const origin = workbenchOrigin(url);
  const started = performance.now();
  const headers: Record<string, string> = {};
  const cookie = options.jar?.header();
  if (cookie) headers.cookie = cookie;
  if (options.jar?.authorization) headers.authorization = options.jar.authorization;
  const response = await attested(
    origin,
    "POST",
    `${WORKBENCH_BASE_PATH}/actions/${encodeURIComponent(name)}`,
    { headers, body: JSON.stringify({ input }), signal: options.signal },
  );
  const durationMs = Math.round(performance.now() - started);
  const setCookie = response.headers["set-cookie"];
  if (options.jar && setCookie?.length) options.jar.apply(setCookie);
  const body = parseJson(response.text);
  const ok = okBody.safeParse(body);
  if (ok.success && response.status >= 200 && response.status < 300) {
    return {
      ok: true,
      status: response.status,
      output: ok.data.output,
      ...(ok.data.events && { events: ok.data.events }),
      ...(ok.data.diagnostics && { diagnostics: ok.data.diagnostics }),
      durationMs,
    };
  }
  const failed = errorBody.safeParse(body);
  if (failed.success)
    return {
      ok: false,
      status: response.status,
      error: failed.data.error,
      ...(failed.data.diagnostics && { diagnostics: failed.data.diagnostics }),
      durationMs,
    };
  return {
    ok: false,
    status: response.status,
    error: {
      code: "protocol",
      message: `Action ${name} returned HTTP ${response.status} without a Protocol v2 body.`,
    },
    durationMs,
  };
}
