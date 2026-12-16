/**
 * EZ Workbench actions — this app's real operations, callable by agents without a browser.
 * Written by `ezcoder-workbench adopt`. Protocol and safety rules live in ./runtime.ts.
 *
 * AGENT INSTRUCTIONS — read before editing:
 * 1. Map every action to the app's EXISTING service/server functions: the same functions the UI's
 *    routes, server actions or handlers call. Import them; never re-implement business logic here,
 *    never write to the database directly, never add a parallel code path.
 * 2. Resolve the caller in `resolveSession` with the app's OWN session/auth code (the helper its
 *    routes use to read the session cookie or Authorization header). Never trust a user id from
 *    the input, never escalate privileges; authorization stays in the service functions.
 *    Middleware-based auth (Passport, express-session, Fastify/Hono middleware) is available through
 *    the framework objects in `native` / `ctx.native`; the glue file exports typed helpers for it.
 * 3. Validate input with the app's existing schemas when it has them (`input.parse`, e.g.
 *    `CreateProjectSchema.parse`) and describe the input in `input.jsonSchema` for the catalog.
 * 4. `kind: "query"` must not change state. `kind: "command"` changes state.
 * 5. Sign-in: an `auth: "none"` command calls the app's real login function and forwards its
 *    session cookie with `ctx.setCookie(...)`, so `ezcoder-workbench session start` can reuse it.
 * 6. Logic written inline in a route handler: first move it, unchanged, into a service function,
 *    make the route call that function, then call it here too. Never copy the logic.
 * 7. Replace each TODO stub, then run `ezcoder-workbench doctor --url <dev origin>` and
 *    `ezcoder-workbench catalog sync --url <dev origin>`. Delete stubs you do not need.
 */
import { WorkbenchError, createWorkbench, workbenchActionFactory } from "./runtime.js";

// TODO: import the app's real session helper and service functions, for example:
// import { getCurrentUser } from "../auth/session.js";
// import { listProjects, createProject } from "../services/projects.js";

/** TODO: replace with the app's own session/user type. */
type Session = { userId: string };

const defineAction = workbenchActionFactory<Session>();

const todo = (what: string): never => {
  throw new WorkbenchError("internal", `TODO: map ${what} to the app's existing service function.`);
};

export const actions = [
  defineAction({
    name: "session.whoami",
    kind: "query",
    description: "Return the signed-in user as the app's own session code resolves it.",
    input: { jsonSchema: { type: "object", properties: {} } },
    auth: "session",
    run: (_input, ctx) => ({ userId: ctx.session.userId }),
  }),
  defineAction({
    name: "example.list",
    kind: "query",
    description: "TODO: list records through the same service function the UI's list page uses.",
    input: {
      jsonSchema: {
        type: "object",
        properties: { limit: { type: "integer", minimum: 1, maximum: 100 } },
      },
    },
    auth: "session",
    run: (_input: { limit?: number }) => todo("example.list"),
  }),
  defineAction({
    name: "example.create",
    kind: "command",
    description:
      "TODO: create a record through the same service function the UI's form submits to.",
    input: {
      jsonSchema: {
        type: "object",
        properties: { title: { type: "string", minLength: 1, maxLength: 200 } },
        required: ["title"],
      },
    },
    auth: "session",
    run: (_input: { title: string }) => todo("example.create"),
  }),
];

export const workbench = createWorkbench<Session>({
  app: "my-app",
  actions,
  // TODO: call the app's own session resolution, e.g. `return getCurrentUser(request)`.
  // @ez-workbench:session-hint
  resolveSession: (_request, _native) => null,
});
