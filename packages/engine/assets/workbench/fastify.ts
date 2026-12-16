/**
 * EZ Workbench glue for Fastify (written by `ezcoder-workbench adopt`).
 *
 *   for (const path of workbenchRoutes) app.all(path, workbenchFastifyHandler);
 *
 * Register it after the app's session/auth plugins (@fastify/session, @fastify/secure-session,
 * @fastify/passport) so `fastifyNative(ctx.native).request` carries `request.user`/`request.session`,
 * and exclude WORKBENCH_BASE_PATH from CSRF protection (@fastify/csrf-protection): Workbench requests
 * carry their own HMAC proof.
 *
 * In actions.ts: resolveSession: (_request, native) => fastifyNative(native)?.request.user ?? null
 */
import { workbench } from "./actions.js";
import { WORKBENCH_BASE_PATH, type Workbench } from "./runtime.js";

export const workbenchRoutes = [WORKBENCH_BASE_PATH, `${WORKBENCH_BASE_PATH}/*`];

export interface FastifyRequestLike {
  url: string;
  method: string;
  headers: Record<string, string | string[] | undefined>;
  body?: unknown;
  user?: unknown;
  session?: unknown;
  [key: string]: unknown;
}
export interface FastifyReplyLike {
  code(status: number): unknown;
  header(name: string, value: string | string[]): unknown;
  send(payload?: string): unknown;
  [key: string]: unknown;
}
export interface FastifyNative {
  request: FastifyRequestLike;
  reply: FastifyReplyLike;
}

/** `{ request, reply }` from `ctx.native` (or `resolveSession`'s second argument). */
export function fastifyNative(native: unknown): FastifyNative | undefined {
  return native && typeof native === "object" && "request" in native && "reply" in native
    ? (native as FastifyNative)
    : undefined;
}

export function createFastifyHandler(target: Workbench) {
  return async function handle(request: FastifyRequestLike, reply: FastifyReplyLike) {
    const url = new URL(request.url, `http://${String(request.headers.host ?? "127.0.0.1")}`);
    const headers = new Headers();
    for (const [name, value] of Object.entries(request.headers)) {
      if (Array.isArray(value)) for (const item of value) headers.append(name, item);
      else if (value !== undefined) headers.set(name, value);
    }
    const body =
      request.method === "GET" || request.method === "HEAD"
        ? undefined
        : typeof request.body === "string"
          ? request.body
          : JSON.stringify(request.body ?? {});
    const response = await target.fetch(
      new Request(url, { method: request.method, headers, body }),
      { request, reply } satisfies FastifyNative,
    );
    reply.code(response.status);
    response.headers.forEach((value, name) => {
      if (name !== "set-cookie") reply.header(name, value);
    });
    const cookies = response.headers.getSetCookie();
    if (cookies.length) reply.header("set-cookie", cookies);
    return reply.send(await response.text());
  };
}

let handler: ReturnType<typeof createFastifyHandler> | undefined;

/** Created on first use, so actions.ts may import `fastifyNative` without an import cycle. */
export function workbenchFastifyHandler(request: FastifyRequestLike, reply: FastifyReplyLike) {
  handler ??= createFastifyHandler(workbench);
  return handler(request, reply);
}
