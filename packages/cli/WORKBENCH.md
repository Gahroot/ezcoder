# Workbench

Workbench lets an agent control and verify a running dev app in two independent ways:

- **UI batches** drive the real UI in a fresh browser. They need no project code changes.
- **App actions** (Workbench v2) call the app's own server functions through a small vendored
  runtime, with no browser. Calls, state queries, saved sessions, workflows and catalog drift checks
  run in milliseconds and share the app's validation, authorization and state transitions with the UI.

The `workbench` agent tool is discoverable through tool search. From a shell, use
`ezcoder-workbench` (the lightweight entry point installed with `@prestyj/cli`) or
`ezcoder workbench`. Every command prints JSON on stdout and exits 1 on failure, refusal, a failed
expectation or catalog drift.

## UI batches

1. Run `ezcoder-workbench discover` from the project root. It detects common Next, Vite, Node,
   Rails, Nuxt, Astro, SvelteKit and Angular layouts and reports dev-server hints and named actions.
   The hints are not running servers. Discovery re-reads project metadata and the optional catalog
   each time; it does not run project scripts, read `.env` or generate privileged routes.
2. Start the app in an isolated development environment with synthetic data. Do not point it at
   production services or a tunnel. Use an existing Chrome or Playwright Chromium installation.
3. Send a batch with a visible outcome assertion **after** the last action:

```json
{
  "steps": [
    { "op": "open", "path": "/renewals" },
    { "op": "click", "target": { "role": "link", "name": "Amber Supply" } },
    { "op": "fill", "target": { "label": "Reviewer note" }, "value": "Reviewed fixture" },
    { "op": "click", "target": { "role": "button", "name": "Approve" } },
    { "op": "assert", "target": { "text": "Renewal approved", "exact": true } },
    { "op": "diagnostics" },
    { "op": "screenshot" }
  ]
}
```

Use `ezcoder-workbench batch --url http://127.0.0.1:5173 --file steps.json` or pipe JSON on stdin.
Add `--compact` to return only evidence and errors instead of an acknowledgement for every step.
For a job that promises genuine UI proof, use `--require-journey` so observations, standalone
assertions and `direct-assisted` runs cannot accidentally pass the job.
`open`, `click`, `fill`, `press`, `select` and `assert` use real browser navigation, controls and
visible-element assertions. `inspect`, `snapshot`, `screenshot` and `diagnostics` report observations.
Each batch uses a fresh browser context, with no imported cookies or shared profile. Workbench
requires a single loopback origin, filters external browser requests and blocks service workers.
This is not an egress sandbox for the browser or the app server; enforce isolation separately,
including any server-side calls and browser requests issued by redirects.
Apps involving cross-origin login, separate API ports without a dev proxy, or service worker flows
need the independent browser path. Unexpected native confirmations are dismissed and fail the batch;
Workbench never silently approves a dialog on behalf of the user. Screenshots may contain data from the app; keep artifacts local
and do not run against real personal or customer data.

## Optional catalog

Add `.ezcoder/workbench.json` at the project root only when a stable action name saves work. Use
role/label locators from the real app, not a separate screen or alternate business logic:

```json
{
  "version": 1,
  "actions": {
    "renewal.approve": { "op": "click", "target": { "role": "button", "name": "Approve" } },
    "renewal.note": { "op": "fill", "target": { "label": "Reviewer note" } }
  },
  "fixtures": { "empty-list": { "preferences": "{}" } },
  "domain": { "health": { "method": "GET", "path": "/health" } }
}
```

Call the UI entries as `{ "op": "action", "name": "renewal.approve" }` or add `value` for
`fill` and `select`. Workbench validates the whole batch first and stops on the first failed step. If you requested
diagnostics or a screenshot later in the batch, it captures them best-effort before closing the
failed page; it does not run any more actions.
A renamed or broken control fails instead of silently falling back to a different route.

## What counts as proof

- `ui-journey`: the batch made a real UI interaction and a visible assertion after its last change.
  This describes the evidence path, not exhaustive coverage. Assert the customer's expected outcome,
  not merely that a button exists.
- `ui-assertion` or `observation`: a narrower check, not proof of a journey.
- `direct`: an app action ran through the attested Workbench v2 runtime, the app's own service
  functions and its own session code. This is **functional** evidence (the logic, validation,
  authorization and state change work). It is **never** UI-journey evidence: it does not show that
  the page renders, that a control exists, or that a user can reach the feature.
- `direct-assisted`: the batch wrote synthetic browser storage (`fixture`) or called a named,
  app-owned endpoint (`domain`). **Never** count this as independent user-journey evidence, even if
  it later takes a screenshot or passes a visible assertion.
- `failed`: see the failed step. No UI or direct fallback changes that result.

Direct calls never produce or upgrade to `ui-journey`. A workflow reports each part's proof
separately; `workflow run --require-journey` passes only when one of its browser parts is itself a
`ui-journey`, so a workflow of calls alone always fails it. Use calls to set up and check state
fast, and a browser batch (or the independent browser tool) for the user's journey and the pixels.

Batch fixture and domain operations are CLI-only and opt-in via `--allow-direct`. Fixtures change only the fresh
browser context's `localStorage`. Domain actions additionally require that the app attest a
sandbox using an ephemeral `EZ_WORKBENCH_SANDBOX_KEY` (at least 32 characters). The Workbench CLI
sends a random `challenge` to `GET /.well-known/ez-workbench`; a sandbox-only handler returns
`x-ez-workbench-sandbox` with the hex HMAC-SHA256 of `ez-workbench:v1:<challenge>`.
Only return that header **after** the app verifies its own isolated database and other service
identities. Never include this handler or key in a production deploy. Workbench does not install
it or provision a database. Domain actions call existing app APIs with ordinary authorization;
there is no arbitrary shell, database handle, privilege escalation, or redirect fallback.

## App actions (Workbench v2)

### Adopt

```sh
ezcoder-workbench adopt --dry-run        # show what would be written
ezcoder-workbench adopt                  # or --framework next|express|fastify|hono|node, --lang ts|js
```

`adopt` detects the framework (the same discovery as `discover`) and writes the runtime, an actions
file and the framework glue. It never overwrites an existing file. It adds
`.ezcoder/workbench/sessions/` and `.ezcoder/workbench/runs/` to `.gitignore`. Nothing is added to
the app's dependencies.

TypeScript projects (a `tsconfig.json` or a `typescript` dependency) get `.ts` files. Plain
JavaScript projects get `.js` files: CommonJS (`require`) unless `package.json` says
`"type": "module"` or the app is Next.js. The JS is generated from the same TypeScript templates with
the types stripped, so both stay identical. Override the choice with `--lang ts|js`.

- `runtime`: the dependency-free Protocol v2 runtime. It uses fetch-standard
  `Request -> Response`, so it runs on Node 18+, Bun and edge runtimes. You should not need to edit it.
- `actions`: TODO stubs. Map **every** action to the app's **existing** service/server functions
  (the ones its routes, server actions or handlers call). Resolve the caller in `resolveSession` with
  the app's **own** session/auth code. Reuse its schemas as `input.parse`. Never write a parallel
  implementation, raw database writes or a privilege bypass. A login action calls the real login
  function. It forwards that function's cookie with `ctx.setCookie(...)`, or lets the app's own
  session middleware set the cookie (see below).
- Framework glue. `adopt` prints the exact mount line for it:
  - Next.js: an App Router route at `app/.well-known/ez-workbench/[[...path]]/route.ts`, plus
    `next.ts` helpers next to the actions file.
  - Express/Connect and plain `node:http`: `node.ts`. Mount it with `app.use(workbenchMiddleware)` or
    `if (await handleWorkbench(req, res)) return;`.
  - Fastify: `fastify.ts`.
  - Hono: `hono.ts`.

#### Middleware-based auth (Express/Passport, express-session, Fastify, Hono)

The glue passes the framework's own objects to `resolveSession(request, native)` and to actions as
`ctx.native`:

- Express/Connect: `{ req, res }`.
- Fastify: `{ request, reply }`.
- Hono: the context `c`.

So actions see exactly what the app's routes see. The glue files export typed helpers:

```ts
import { expressRequest, expressLogin } from "./node.js";

createWorkbench<User>({
  app: "todos",
  actions,
  resolveSession: (_request, native) => (expressRequest(native)?.user as User) ?? null, // req.user
});

defineAction({
  name: "auth.login",
  kind: "command",
  auth: "none",
  description: "Sign in like POST /login/password.",
  input: {
    jsonSchema: {
      type: "object",
      properties: { username: { type: "string" }, password: { type: "string" } },
      required: ["username", "password"],
    },
  },
  async run(input, ctx) {
    const user = await verifyPassword(input.username, input.password); // the app's own check
    await expressLogin(ctx.native, user); // the app's own req.login: session + cookie as usual
    return { id: user.id };
  },
});
```

Mount `workbenchMiddleware` **after** the session and auth middleware (`express-session`,
`passport.session()` / `passport.authenticate("session")`, cookie parsers), so `req.user`,
`req.session` and `req.login` exist. Mount it **before** CSRF middleware (`csurf`, `csrf-csrf`,
`lusca`) and the 404 handler. Workbench requests carry their own HMAC proof, so they need no CSRF
token. If CSRF protection is global, skip `/.well-known/ez-workbench` in it. Body parsers may run
before or after. Fastify (`fastifyNative(native)?.request.user`) and Hono
(`honoContext(native)?.get("user")`) work the same way: register after the auth plugins and outside
CSRF protection.

#### Next.js

- Exclude `/.well-known/ez-workbench` from auth middleware/proxy matchers (`middleware.ts` or
  `proxy.ts`, for example NextAuth's `authorized` callback). Otherwise signed-out Workbench requests
  are redirected to the login page. `adopt` warns when it finds such a file, for example
  `matcher: ['/((?!api|_next/static|_next/image|\\.well-known/ez-workbench|.*\\.png$).*)']`.
- The app's own `auth()` and `cookies()` work in the route, so `resolveSession` can call them.
- Server actions end a successful mutation with `redirect()`, which throws. Wrap them with
  `runServerAction` from `next.ts`: a redirect becomes `{ redirectedTo }` (success).
  `notFound()`, `forbidden()` and `unauthorized()` become the matching errors. For form-bound
  actions, `toFormData(input)` builds the `FormData`:

```ts
run: (input) => runServerAction(() => createInvoice({}, toFormData(input))),
// -> { redirectedTo: "/dashboard/invoices" }, or { result: { errors, message } } on validation errors
```

#### Logic inlined in a route handler

When the behaviour lives inside a route handler, do not copy it into the action. First move it,
unchanged, into a service function. Then make the route call that function and the action call it
too. The route keeps its HTTP concerns (parsing the form, redirects, rendering). Check the UI still
behaves the same, for example with a browser batch.

```js
// Before: logic only reachable through HTTP
router.post("/", (req, res, next) => {
  db.run(
    "INSERT INTO todos (owner_id, title, completed) VALUES (?, ?, ?)",
    [req.user.id, req.body.title, req.body.completed ? 1 : 0],
    (err) => (err ? next(err) : res.redirect("/")),
  );
});

// After: one service function, two callers
function createTodo(user, { title, completed }) {
  return new Promise((resolve, reject) =>
    db.run(
      "INSERT INTO todos (owner_id, title, completed) VALUES (?, ?, ?)",
      [user.id, title, completed ? 1 : 0],
      function (err) {
        err ? reject(err) : resolve({ id: this.lastID });
      },
    ),
  );
}
router.post("/", (req, res, next) =>
  createTodo(req.user, { title: req.body.title, completed: req.body.completed }).then(
    () => res.redirect("/"),
    next,
  ),
);
// actions.js
defineAction({
  name: "todos.create",
  kind: "command",
  auth: "session",
  /* … */ run: (input, ctx) => createTodo(ctx.session, input),
});
```

An action example with an existing schema:

```ts
defineAction({
  name: "projects.create",
  kind: "command", // "query" must not change state
  description: "Create a project like the New project form does.",
  input: {
    parse: CreateProjectSchema.parse,
    jsonSchema: {
      type: "object",
      properties: { name: { type: "string", minLength: 1 } },
      required: ["name"],
    },
  },
  auth: "session",
  run: (input, ctx) => createProject(ctx.session.userId, input), // the same service the UI calls
});
```

Run the dev server and Workbench with the same ephemeral key, never in production:
`export EZ_WORKBENCH_SANDBOX_KEY=$(openssl rand -hex 32)`. Then check the setup with
`ezcoder-workbench doctor --url http://127.0.0.1:3000`. It reports, with plain fixes, whether the
adapter is present, the key is set, the app is reachable, attestation works and the catalog has drifted.

### Commands

```sh
ezcoder-workbench actions --url http://127.0.0.1:3000          # live catalog; saved appActions without --url
ezcoder-workbench session start dev --url http://127.0.0.1:3000 --login auth.login \
  --input '{"email":"dev@example.test","password":"dev-password"}'
ezcoder-workbench call projects.create --url http://127.0.0.1:3000 --session dev \
  --input '{"name":"Demo"}' --expect '/id exists' --expect '/name == "Demo"'
ezcoder-workbench state projects.list --url http://127.0.0.1:3000 --session dev --expect '/items length== 1'
ezcoder-workbench workflow run create-project --url http://127.0.0.1:3000 --session dev
ezcoder-workbench catalog sync --url http://127.0.0.1:3000     # write appActions, report drift
ezcoder-workbench catalog check --url http://127.0.0.1:3000    # drift only; exit 1 on drift
ezcoder-workbench session list
ezcoder-workbench session end dev
```

- `call` checks input against the action's JSON Schema before sending. The supported subset is
  `type`, `properties`, `required`, `additionalProperties: false`, `enum`, `items`,
  `minimum`/`maximum`, `minLength`/`maxLength`, `minItems`/`maxItems` and `pattern`. The server
  validates again. `--input` takes JSON, or use `--file F`.
- `--expect '<json-pointer> <op> <json>'` checks the output and can be repeated. The ops are `==`,
  `!=`, `exists`, `contains`, `>`, `<` and `length==`. A failed expectation exits 1.
- `state` is `call` restricted to `kind: "query"` actions. Agents may use it in plan mode.
- Sessions are cookie jars in `.ezcoder/workbench/sessions/<name>.json` (mode 0600, gitignored,
  local only, never sent to Fleet). Set-Cookie from any call updates the session. Use
  `--token-from /ptr` on `session start` for apps that use a bearer token instead of a cookie.
- Workflows live in `.ezcoder/workbench/workflows/<name>.json`:

```json
{
  "steps": [
    {
      "call": "projects.create",
      "input": { "name": "Demo" },
      "save": "project",
      "expect": ["/id exists"]
    },
    { "call": "projects.get", "input": { "id": "${project.id}" }, "save": "loaded" },
    { "assert": ["/loaded/name == \"Demo\""] },
    {
      "browser": [
        { "op": "open", "path": "/projects" },
        { "op": "assert", "target": { "text": "Demo" } }
      ]
    }
  ]
}
```

A `${var.path}` placeholder (or `${var/json/pointer}`) reads a saved output. `assert` pointers
start with the variable name. `browser` parts are ordinary UI batches in a fresh browser context.
The result lists each step, each part's proof and an overall summary. `--vars '{"k":...}'` seeds
variables. A workflow stops at the first failed step.

- `catalog sync` writes the live actions to `.ezcoder/workbench.json` under `appActions`, as
  catalog `version: 2`. It keeps the UI `actions`, `fixtures` and `domain` entries. Version 1 files
  keep working.
- Every `call`, `state`, `session start` and `workflow` run appends one compact line to
  `.ezcoder/workbench/runs/<date>.jsonl`. These records stay local.
- Calls and workflows without a browser part never launch a browser. The client reuses one HTTP
  keep-alive agent and caches the catalog per process, revalidated with its ETag.

### Safety

The runtime answers only when `NODE_ENV` is not `production` and `EZ_WORKBENCH_SANDBOX_KEY` has 32
or more characters. In production it returns 404. The client refuses under the same conditions
before sending anything. Every request must prove the key and every answer must attest it, so a
stray server or a production deploy without the key cannot be driven. Point it only at an isolated
dev database with synthetic data. Actions run with the caller's own session and the app's normal
authorization: there is no shell, database handle, impersonation or privilege escalation.

## Protocol v2 (for any language)

Any server can implement this protocol; the vendored TypeScript runtime is one implementation.
`KEY` is `EZ_WORKBENCH_SANDBOX_KEY`. `HMAC(m)` is the lowercase hex HMAC-SHA256 of `m` under `KEY`.

1. Refuse completely (404) when running in production. Answer 503 when `KEY` is unset or shorter
   than 32 characters.
2. Every request carries `?challenge=<hex>` (32–128 lowercase hex characters, fresh each time) and
   the header `x-ez-workbench-client: HMAC("ez-workbench:v2:client:" + challenge)`. Reject a missing
   or wrong proof with 401, using a constant-time comparison.
3. Every answer to a verified request carries
   `x-ez-workbench-sandbox: HMAC("ez-workbench:v2:" + challenge)`. Workbench rejects any response
   without it.
4. `GET /.well-known/ez-workbench?challenge=…` returns
   `{ "protocol": 2, "app": string, "actions": ActionInfo[] }`, where
   `ActionInfo = { name, kind: "query"|"command", description, input: JSONSchema, output?: JSONSchema, auth: "session"|"none", tags?: string[] }`.
   An `ETag` is optional; Workbench sends `If-None-Match` and accepts 304.
5. `POST /.well-known/ez-workbench/actions/<name>?challenge=…` takes `{ "input": any }` plus the
   session's `Cookie`/`Authorization`. It returns
   `{ "ok": true, "output": any, "events"?: any[], "diagnostics"?: { "durationMs": number, "logs"?: string[] } }`
   with status 200, or `{ "ok": false, "error": { "code", "message", "issues"?: [{ "path", "message" }] } }`
   with the matching status: `validation` 400, `unauthorized` 401, `forbidden` 403, `not_found`
   404, `conflict` 409, `internal` 500. `Set-Cookie` on the response updates the Workbench session.

## Independent verification and Fleet

Use EZ Coder's **browser** tool for an independent script that does not use the Workbench catalog
or direct actions. Use **EZ EYES** visual probes for independent pixels: `ezcoder-eyes detect`
shows the applicable probes; existing projects can see them with `ezcoder-eyes list`. On a dev
project with the visual probe already installed, run `.ezcoder/eyes/visual.sh http://127.0.0.1:5173/...`
to capture a separate browser image. Compare the image to the expected layout independently of the
Workbench result. Do not use
a screenshot in place of an assertion, or a passing API fixture in place of a user journey.

From an assigned Fleet agent, prefer its built-in `workbench` tool: run the server in that worker's
isolated workspace and use its actual listening origin. The parent receives the Workbench verdict
separately from worker completion. Screenshot paths in an agent report are local to that node;
use a Fleet job with artifact collection when the evidence files must come back to this machine.

On Fleet, use your existing isolated browser/test job (`ezcoder fleet run <job> --node <paired-node>
--wait`). Start the fixture app inside the **same job environment**, run `ezcoder-workbench batch`
against its loopback address, and collect stdout JSON and screenshots as job artifacts. The job's
image needs the matching CLI and Chrome or Playwright Chromium. For example, once the app is ready,
`mkdir -p out && ezcoder-workbench batch --url http://127.0.0.1:5173 --file tests/journey.json
--artifacts out --require-journey > out/workbench.json` preserves the assertion exit code and puts screenshots under
`out/`. Configure `out/**` as the existing job's artifacts. Never forward the app's production
credentials or a personal browser profile to Fleet. Workbench itself does not autostart jobs or
fall back to a different machine.

App-action commands run on Fleet the same way: start the app with its own ephemeral key in the
job, adopt and sync on the developer machine, and commit `.ezcoder/workbench.json` and workflows, not
sessions or run records.

From the EZ Coder checkout, run `node packages/cli/bench/workbench-smoke.mjs` after building
engine and CLI. It uses an isolated synthetic app and already-installed Chromium to verify the
real journey, the failure screenshot, and the strict proof exit code.

[Repeatable benchmark and limitations](bench/WORKBENCH.md)
