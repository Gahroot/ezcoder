/**
 * EZ Workbench glue for Hono (written by `ezcoder-workbench adopt`). Works on Node, Bun and edge.
 *
 *   for (const path of workbenchRoutes) app.all(path, workbenchHonoHandler);
 *
 * Register it after the app's session/auth middleware so `honoContext(ctx.native).get("user")`
 * (or whatever the app's middleware sets) is available, and exclude WORKBENCH_BASE_PATH from
 * `csrf()`: Workbench requests carry their own HMAC proof.
 * On Cloudflare Workers pass bindings instead of process.env: createWorkbench({ ..., env }).
 *
 * In actions.ts: resolveSession: (_request, native) => honoContext(native)?.get("user") ?? null
 */
import { workbench } from "./actions.js";
import { WORKBENCH_BASE_PATH } from "./runtime.js";

export const workbenchRoutes = [WORKBENCH_BASE_PATH, `${WORKBENCH_BASE_PATH}/*`];

/** The parts of Hono's `Context` Workbench uses; the real `c` is passed through untouched. */
export interface HonoContextLike {
  req: { raw: Request };
  get(key: string): unknown;
  [key: string]: unknown;
}

/** The Hono context `c` from `ctx.native` (or `resolveSession`'s second argument). */
export function honoContext(native: unknown): HonoContextLike | undefined {
  return native && typeof native === "object" && "req" in native && "get" in native
    ? (native as HonoContextLike)
    : undefined;
}

export const workbenchHonoHandler = (c: { req: { raw: Request } }): Promise<Response> =>
  workbench.fetch(c.req.raw, c);
