/**
 * EZ Workbench glue for Express/Connect and plain node:http (written by `ezcoder-workbench adopt`).
 *
 * Express/Connect: `app.use(workbenchMiddleware)` AFTER the app's session and auth middleware
 * (express-session, passport.session()/passport.authenticate("session"), cookie parsers), so actions
 * see `req.user`, `req.session` and `req.login` exactly like the app's routes do, and BEFORE CSRF
 * middleware (csurf, csrf-csrf, lusca) and the 404 handler. Workbench requests carry their own HMAC
 * proof, so they need no CSRF token; if CSRF is global, skip WORKBENCH_BASE_PATH in it instead.
 * Body parsers may run before or after: both work.
 *
 * node:http: `if (await handleWorkbench(req, res)) return;` at the top of the request handler.
 *
 * In actions.ts:
 *   resolveSession: (_request, native) => expressRequest(native)?.user ?? null,
 *   run: async (input, ctx) => { const user = await verify(input); await expressLogin(ctx.native, user); ... }
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { workbench } from "./actions.js";
import type { Workbench } from "./runtime.js";

const MAX_BODY = 1024 * 1024;

/** Express/Connect request as middleware decorates it. Loosely typed: no Express types needed. */
export type ExpressRequestLike = IncomingMessage & {
  user?: unknown;
  session?: unknown;
  body?: unknown;
  /** Passport: `req.login(user, [options], done)`. */
  login?: (user: unknown, ...rest: unknown[]) => void;
  logIn?: (user: unknown, ...rest: unknown[]) => void;
  logout?: (...rest: unknown[]) => void;
};
export interface NodeNative {
  req: ExpressRequestLike;
  res: ServerResponse;
}

function isNodeNative(native: unknown): native is NodeNative {
  return !!native && typeof native === "object" && "req" in native && "res" in native;
}

/** `{ req, res }` from `ctx.native` (or `resolveSession`'s second argument); undefined elsewhere. */
export function nodeNative(native: unknown): NodeNative | undefined {
  return isNodeNative(native) ? native : undefined;
}

/** The middleware-decorated request (`req.user`, `req.session`, …). */
export function expressRequest(native: unknown): ExpressRequestLike | undefined {
  return nodeNative(native)?.req;
}

/**
 * Sign in through the app's own Passport `req.login` (session regeneration and the session cookie
 * happen exactly as in the app's login route).
 */
export function expressLogin(native: unknown, user: unknown, options?: unknown): Promise<void> {
  const req = expressRequest(native);
  const login = req?.login ?? req?.logIn;
  if (!req || !login)
    return Promise.reject(
      new Error(
        "req.login is unavailable: mount workbenchMiddleware after the session and passport middleware.",
      ),
    );
  return new Promise((resolve, reject) => {
    const done = (error?: unknown) => (error ? reject(error) : resolve());
    if (options === undefined) login.call(req, user, done);
    else login.call(req, user, options, done);
  });
}

/** Sign out through the app's own `req.logout`. */
export function expressLogout(native: unknown): Promise<void> {
  const req = expressRequest(native);
  if (!req?.logout) return Promise.resolve();
  const logout = req.logout;
  return new Promise((resolve, reject) =>
    logout.call(req, (error?: unknown) => (error ? reject(error) : resolve())),
  );
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of req) {
    const bytes =
      typeof chunk === "string" ? new TextEncoder().encode(chunk) : (chunk as Uint8Array);
    size += bytes.byteLength;
    if (size > MAX_BODY) throw new Error("Workbench body is limited to 1 MiB.");
    chunks.push(bytes);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function createNodeHandler(target: Workbench) {
  return async function handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "127.0.0.1"}`);
    if (!target.matches(url.pathname)) return false;
    const method = req.method ?? "GET";
    let body: string | undefined;
    if (method !== "GET" && method !== "HEAD") {
      // A body parser that already consumed the stream leaves the parsed value on req.body.
      const parsed = (req as { body?: unknown }).body;
      body = req.readableEnded
        ? typeof parsed === "string"
          ? parsed
          : JSON.stringify(parsed ?? {})
        : await readBody(req);
    }
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) {
      if (Array.isArray(value)) for (const item of value) headers.append(name, item);
      else if (value !== undefined) headers.set(name, value);
    }
    const native: NodeNative = { req: req as ExpressRequestLike, res };
    const response = await target.fetch(new Request(url, { method, headers, body }), native);
    res.statusCode = response.status;
    response.headers.forEach((value, name) => {
      if (name !== "set-cookie") res.setHeader(name, value);
    });
    // Keep cookies the app's middleware already set (e.g. express-session after req.login).
    const cookies = response.headers.getSetCookie();
    if (cookies.length) {
      const existing = res.getHeader("set-cookie");
      res.setHeader("set-cookie", [
        ...(existing === undefined ? [] : Array.isArray(existing) ? existing : [String(existing)]),
        ...cookies,
      ]);
    }
    res.end(Buffer.from(await response.arrayBuffer()));
    return true;
  };
}

let handler: ReturnType<typeof createNodeHandler> | undefined;

/** Created on first use, so actions.ts may import the helpers above without an import cycle. */
export function handleWorkbench(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  handler ??= createNodeHandler(workbench);
  return handler(req, res);
}

export function workbenchMiddleware(
  req: IncomingMessage,
  res: ServerResponse,
  next: (error?: unknown) => void,
): void {
  handleWorkbench(req, res).then((handled) => {
    if (!handled) next();
  }, next);
}
