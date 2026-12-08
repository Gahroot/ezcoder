---
name: workbench
description: "Use when building or maintaining a web app, or verifying how one behaves: adopt a Workbench adapter, map actions to the app's own services, test with direct calls and browser journeys. Do NOT use for CLIs, libraries or styling."
metadata:
  version: "2026.12.08"
---

# Workbench

Workbench drives a running dev app two ways:

- **Direct**: `call`, `state` and `workflow` run the app's own actions over a small dev-only HTTP adapter. No browser, fast, cheap. Proof `direct`: functional evidence only.
- **Browser**: `batch` (and `browser` steps inside a workflow) clicks through the real UI in a fresh browser. Only a passing journey gives proof `ui-journey`.

Use the `workbench` tool when you have it; the same surface is `ezcoder-workbench <command>` (or `ezcoder workbench <command>`) in bash. Everything prints JSON and exits 1 on a failure or a failed expectation.

## When to use which

| Change                                                          | Prove it with                                                                      |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Logic, validation, permissions, data, API behaviour             | `call` / `state` / `workflow` (direct)                                             |
| Anything a user sees or clicks: layout, copy, forms, navigation | a browser journey (`batch`, or the `browser` tool), plus direct calls for the data |
| Visual quality                                                  | screenshots from a browser journey, judged by eye or by `ui-design` scripts        |

Direct proof never stands in for UI proof. `--require-journey` passes only when a browser part is itself `ui-journey`. Say which kind you have in your report: "direct: todos.create passed" is not "the form works".

## Adopt

Every web app you build or change gets an adapter, as part of the work:

1. `workbench adopt` (or `ezcoder-workbench adopt --dry-run` first). It detects the framework; force one with `--framework next|express|fastify|hono|node`. It writes a dependency-free runtime file, framework glue, an actions file with TODO stubs, and gitignores `.ezcoder/workbench/`. Plain JavaScript projects (no `tsconfig.json`, no `typescript` dependency) get `.js` files: CommonJS unless `"type": "module"`. Force with `--lang ts|js`. It never overwrites existing files: if a file is already there, merge by hand.
2. Wire the glue as its header comment says. The runtime is a fetch-style `Request -> Response` handler for `/.well-known/ez-workbench`:
   - **Next.js App Router**: a route handler under `app/.well-known/ez-workbench/` re-exports it. Exclude `/.well-known/ez-workbench` from auth `middleware.ts`/`proxy.ts` matchers (adopt warns), or signed-out requests get redirected to login. Wrap server actions in `runServerAction(() => action(...))` from the generated `next.ts`: their `redirect()` is success and comes back as `{ redirectedTo }`; `toFormData(input)` feeds form-bound actions.
   - **Express / Connect**: `app.use(workbenchMiddleware)` AFTER session/auth middleware (express-session, passport) and BEFORE CSRF middleware (csurf etc.) and the 404 handler; if CSRF is global, skip `/.well-known/ez-workbench` in it (requests carry their own HMAC proof).
   - **Fastify / Hono**: register the generated routes after the auth plugins/middleware, outside CSRF protection, before the 404 handler.
   - **Plain Node `http`**: hand `/.well-known/ez-workbench` requests to it at the top of the request listener.
   - **Other stacks** (Python, Go, Rails…): implement the protocol in `WORKBENCH.md`: `GET /.well-known/ez-workbench` lists actions, `POST /.well-known/ez-workbench/actions/<name>` runs one, and each request proves the key (header `x-ez-workbench-client` = HMAC-SHA256 of `ez-workbench:v2:client:<challenge>` with `EZ_WORKBENCH_SANDBOX_KEY`, reject otherwise) and each response answers the challenge (`x-ez-workbench-sandbox` = HMAC-SHA256 of `ez-workbench:v2:<challenge>`).
3. Map each action to the code the UI already calls (see below), delete stubs you do not need, then run the app with `EZ_WORKBENCH_SANDBOX_KEY` set (32+ chars) and `NODE_ENV` not `production`.
4. `workbench doctor --url <origin>` until it is clean, then `workbench catalog sync --url <origin>`.

## Map actions to existing services

The adapter is a thin door into the app, not a second app.

- `run` calls the same service, server action or handler function the UI's route calls. Never re-implement the logic, never write to the database directly, never skip a check the UI path makes.
- Resolve the caller with the app's own auth/session code from the request (cookies, `Authorization`). Mark actions that need a user `auth: "session"`. Never add a bypass, a superuser or a role the UI path would not grant.
- Middleware-based auth: the glue passes the framework's own objects as `resolveSession(request, native)` and `ctx.native` (`{ req, res }` for Express/Connect, `{ request, reply }` for Fastify, `c` for Hono). Use the functions the glue exports: `resolveSession: (_r, native) => expressRequest(native)?.user ?? null`, and a login action that checks credentials with the app's own function then `await expressLogin(ctx.native, user)` (the app's real `req.login`, so its session cookie is set as usual).
- Logic written inline in a route handler: extract it first, unchanged, into a service function; make the route call it, then the action. Never copy it. Re-check the UI path still behaves the same.

  ```js
  // before: router.post("/todos", (req, res, next) => db.run(INSERT, [req.user.id, req.body.title], (e) => e ? next(e) : res.redirect("/")))
  const createTodo = (user, { title }) =>
    new Promise((ok, fail) =>
      db.run(INSERT, [user.id, title], (e) => (e ? fail(e) : ok({ title }))),
    );
  router.post("/todos", (req, res, next) =>
    createTodo(req.user, req.body).then(() => res.redirect("/"), next),
  );
  // actions: run: (input, ctx) => createTodo(ctx.session, input)
  ```

- Validate input with the app's existing schema (zod, valibot, JSON Schema) and publish it as the action's `input` schema.
- `kind: "query"` for reads (allowed in plan mode and for read-only agents via `state`), `kind: "command"` for writes.
- Name actions by domain: `todos.create`, `cart.checkout`, `auth.login`.
- Return errors with the protocol codes (`validation`, `unauthorized`, `forbidden`, `not_found`, `conflict`, `internal`) so expectations can assert on them.

When you add or change a feature, add or update its action in the same change.

## Keep the catalog in sync

- `catalog sync --url <origin>` writes live actions to `.ezcoder/workbench.json` under `appActions` and keeps UI locators and workflows. Commit that file.
- `catalog check --url <origin>` reports drift (added, removed or changed schemas) and exits 1. Run it after changing actions, before finishing.
- `actions` lists the live catalog, or the saved one when no `--url` is given.

## Calls, sessions and assertions

```
workbench session start me --url http://127.0.0.1:3000 --login auth.login --input '{"email":"dev@example.test","password":"dev"}'
workbench call todos.create --url http://127.0.0.1:3000 --session me --input '{"title":"Milk"}' --expect '/title == "Milk"'
workbench state todos.list --url http://127.0.0.1:3000 --session me --expect '/items length== 1'
```

- Input is checked against the action's schema before it is sent.
- `--expect '<json-pointer> <op> <json>'`, repeatable. Ops: `==`, `!=`, `exists`, `contains`, `>`, `<`, `length==`. In bash, avoid `>`/`<` expectations (the shell sees a redirect, and the run will not count as a check); use them through the tool, or in a workflow file.
- Sessions are cookie jars under `.ezcoder/workbench/sessions/` (local, gitignored, mode 0600). Log in with the app's real login action; use dev or seed users only, never real credentials. `session list`, `session end <name>`.

## Workflows

Reusable flows live in `.ezcoder/workbench/workflows/<name>.json`:

```json
{
  "steps": [
    { "call": "todos.create", "input": { "title": "Milk" }, "save": "todo" },
    { "assert": "/todo/id exists" },
    { "call": "todos.complete", "input": { "id": "${todo.id}" } },
    {
      "browser": [
        { "op": "open", "path": "/" },
        { "op": "assert", "target": { "text": "Milk" } }
      ]
    }
  ]
}
```

`workflow run <name|file> --url <origin> [--session S] [--require-journey]` reports each step, each part's proof, and an overall summary. Keep the files that encode real product behaviour; they double as regression checks.

## Diagnostics

- `doctor --url <origin>`: adapter present, key set, reachable, attestation, catalog drift, with plain fixes.
- Failed calls return the error code, validation issues, and the action's `diagnostics` (duration, logs). Read those before opening a browser.
- Runs are recorded under `.ezcoder/workbench/runs/` (local).

## Fleet

Loopback is node-local. On a Fleet worker or job, start the app in that same workspace and run Workbench there against the origin it reports. Sessions never leave the machine that made them, so start a new one on the node. A job can run `ezcoder-workbench workflow run <name> --url <origin> > out/workbench.json` and return the file as an artifact; check its proof kind, not just that the job finished.
