# Workbench

Workbench is built into EZ Coder and does not require project code changes. The `workbench` agent
tool is discoverable through tool search. From a shell, use `ezcoder-workbench` (the lightweight
entry point installed with `@prestyj/cli`) or `ezcoder workbench`.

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
- `direct-assisted`: the batch wrote synthetic browser storage (`fixture`) or called a named,
  app-owned endpoint (`domain`). **Never** count this as independent user-journey evidence, even if
  it later takes a screenshot or passes a visible assertion.
- `failed`: see the failed step. No UI or direct fallback changes that result.

Direct operations are CLI-only and opt-in via `--allow-direct`. Fixtures change only the fresh
browser context's `localStorage`. Domain actions additionally require that the app attest a
sandbox using an ephemeral `EZ_WORKBENCH_SANDBOX_KEY` (at least 32 characters). The Workbench CLI
sends a random `challenge` to `GET /.well-known/ez-workbench`; a sandbox-only handler returns
`x-ez-workbench-sandbox` with the hex HMAC-SHA256 of `ez-workbench:v1:<challenge>`.
Only return that header **after** the app verifies its own isolated database and other service
identities. Never include this handler or key in a production deploy. Workbench does not install
it or provision a database. Domain actions call existing app APIs with ordinary authorization;
there is no arbitrary shell, database handle, privilege escalation, or redirect fallback.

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

From the EZ Coder checkout, run `node packages/cli/bench/workbench-smoke.mjs` after building
engine and CLI. It uses an isolated synthetic app and already-installed Chromium to verify the
real journey, the failure screenshot, and the strict proof exit code.

[Repeatable benchmark and limitations](bench/WORKBENCH.md)
