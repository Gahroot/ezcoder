# Workbench UI benchmark

Run from the checkout with the existing root Playwright installation and cached Chromium. The harness
does not build the CLI or install a browser.

```bash
# Both native browser comparators; no CLI build needed.
node packages/cli/bench/workbench.mjs --baseline-only

# After building the current packages/cli/dist/workbench-cli.js:
node packages/cli/bench/workbench.mjs
```

Use `--iterations 2` for a shorter smoke run (default 6; max 12). The JSON report contains each
iteration's order and measurements, per-workflow medians, and the median **per-pair** difference
(Workbench minus each browser comparator, not a subtraction of aggregate medians). Samples run
sequentially; each consecutive pair of iterations reverses the path order, and the starting order
rotates across those pairs so every path gets each position in a six-iteration full run.

## What runs

| Synthetic UI                       | Visible journey and exact terminal assertion                                                                                                     |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Renewal review, inspired by Triten | Navigate from the review queue to Amber Supply, fill a required reviewer note, approve the renewal, and verify `Amber Supply — review approved`. |
| Return worksheet, inspired by BMF  | Fill $250,000, an 8% gross rate and a 2% fee, calculate, and verify `Net annual return: $15,000`.                                                |

- **`browser-inspect`:** Native Playwright `getByRole`, `getByLabel` and `getByText` locators. It
  makes separate calls with separate JSON responses for navigation, actions, assertion and
  inspections. It inspects the opening page, the review detail after navigation, and the final
  state. One cold browser serves the entire journey, not one browser per call.
- **`browser-batch`:** The same native locators in one call; all steps, the visible assertion and
  one final accessibility snapshot. This is the stronger comparison when the workflow is already
  known. Like Workbench, it can skip intermediate inspections.
- **`workbench`:** One `node packages/cli/dist/workbench-cli.js batch --url ...` invocation with JSON
  on stdin. Actions use a disposable `.ezcoder/workbench.json` catalog with the same role/label
  locators as the native runs. The harness requires UI evidence, a successful exact visible-text
  assertion and a final accessibility snapshot showing the same outcome.

All paths drive real controls on disposable HTML fixtures; none use APIs or inject state. Servers
bind to random `127.0.0.1` ports. The harness supplies disposable CLI cwd/home and browser temp
paths, not the user's credentials or config. It never opens either real project, starts their app
stacks, connects to a database, or calls production services. Browsers, fixture servers and the
scratch workspace are cleaned up after use.

The negative control flips the worksheet's fee from subtraction to addition. Each enabled path must
first verify the wrong result (`$25,000`), then reject the healthy result (`$15,000`) at the final
assertion on a fresh visit to that same broken fixture. Control runs are excluded from the metrics.

## What the numbers mean

- **Elapsed ms:** Monotonic wall time from spawning the child to exit and stdout closure, including
  cold Node and Chromium startup, navigation, interactions, assertions, snapshots and teardown.
  Fixture-server startup, catalog setup, builds and browser installation are outside the timer.
  "Cold" means a fresh process and browser, not a cleared OS cache or reboot.
- **Observation bytes:** Raw UTF-8 stdout returned to the harness, including JSON envelopes and
  newlines but excluding stdin, stderr, and browser network traffic. All three paths take an AI-mode
  Playwright accessibility snapshot at the end. The sequential path returns additional snapshots;
  Workbench also returns per-step metadata. These are **bytes, not LLM tokens**; there is no token
  conversion or cost estimate.
- **Tool invocations:** Actual harness request/response exchanges, not internal Playwright calls,
  HTTP requests, or LLM turns. The native inspection path is a local Playwright adapter, not a replay
  through an agent, MCP or the built-in `browser` tool wrapper.

Both comparators run a scripted, already-known journey. This does not measure model reasoning or
planning, selector discovery or repair, human time, warm-session performance, real app startup,
backend latency, or production outcomes. The benchmark is not a product-wide speed claim.

## Paired comparison

Six pairs per journey, Apple M1 Pro, macOS arm64 (Darwin 25.6.0), Node v24.19.0 and
Playwright 1.65.1. Median values (Workbench uses `--compact`):

| Workflow           | Path            | Elapsed ms | Total JSON bytes | Invocations |
| ------------------ | --------------- | ---------: | ---------------: | ----------: |
| Renewal review     | Browser inspect |        573 |            1,511 |           8 |
| Renewal review     | Workbench       |        619 |              687 |           1 |
| Renewal review     | Browser batch   |        558 |              610 |           1 |
| Return calculation | Browser inspect |        546 |            1,842 |           8 |
| Return calculation | Workbench       |        606 |            1,130 |           1 |
| Return calculation | Browser batch   |        539 |            1,080 |           1 |

Total JSON bytes count serialized input and output. Workbench used 39–55% fewer bytes than
separate inspection calls and 5–13% more than the single native batch. The named action calls
were shorter, but the per-step evidence made the full Workbench payload larger than the native
batch's payload. Cold Workbench ran 46–67 ms slower than the comparators. All three
paths saw the broken calculation and correctly rejected its expected-outcome assertion.
These are workflow plumbing measurements, not real-project speedups or token savings.

For a product pilot, compare the existing **native browser agent workflow** against Workbench and
that independent check using isolated Triten and BMF dev stacks. Use the same model, starting
commit, seeded identities, and success assertions. Capture provider-reported input/output tokens,
wall time, failed/retried steps, and visual evidence. Use several paired repeats with alternating
order, including at least one deliberate visible regression. Do not reuse production credentials
or count fixture or API results as journey success. No real stack, model-token comparison, or
fleet run is included in the numbers above.

## Workbench v2 on real apps (2026-12-08)

`node packages/cli/bench/workbench-v2-real.mjs [--app-dir DIR] [--port 4101] [--runs 5] [--out FILE] [--no-bugs]`
reproduces this from a prepared app folder. The header of the script lists the preparation steps. It
starts the app on loopback with a fresh ephemeral key, runs each task N times in alternating order,
injects one service-layer bug at a time, restarts the app, times the run to a failing signal, then
reverts and stops the app. Results:
`~/.ezcoder/goals/ezfleet/workbench-v2-benchmark-2026-12-08.json`.

App: [passport/todos-express-password](https://github.com/passport/todos-express-password)
@ `0505c28e` (Unlicense; Express 4, Passport local, express-session, csurf, SQLite, EJS). Adoption:
`adopt` 1.2 s; about 2 min of mapping for 6 actions after a behavior-preserving extraction of
the routes' inline SQL into `services/todos.js` and `services/users.js` (both UI routes and actions
call them). Apple M1 Pro, Node 24.19, cached Playwright Chromium. N=5:

| Task                        | Path         | Median ms | Bytes (≈tokens) | Invocations | Pass |
| --------------------------- | ------------ | --------: | --------------: | ----------: | ---- |
| Create todo, it is listed   | Browser only |     4,101 |        127 (32) |           1 | 5/5  |
|                             | Direct       |       365 |     1,223 (306) |           2 | 5/5  |
| Blank title rejected        | Browser only |       675 |        128 (32) |           1 | 5/5  |
|                             | Direct       |       356 |       461 (115) |           2 | 5/5  |
| Other user can't see/delete | Browser only |       958 |        195 (49) |           1 | 5/5  |
|                             | Direct       |       857 |     1,303 (326) |           5 | 5/5  |

Iteration after a deliberate bug (time from rerun to a failing signal, server restart excluded):

| Bug in `services/todos.js`               | Browser only                      | Direct                                  |
| ---------------------------------------- | --------------------------------- | --------------------------------------- |
| Blank title accepted                     | 6,094 ms (visible assert timeout) | 457 ms (`validation` expected, got 200) |
| Delete ignores owner (cross-user delete) | **not detected** (884 ms, passed) | 917 ms (owner's list emptied)           |

Proof rules held: no direct run reported `ui-journey`, and `workflow run --require-journey` on a
calls-only workflow exited 1. Workflows report `proofs: ["direct"]` and `journey: false`.

What the numbers say:

- Direct was 1.1–11x faster per task. Iteration on a broken rule was 13x faster, because a
  failing rule returns a structured error at once instead of waiting for an assertion timeout.
- Direct used _more_ stdout bytes and more invocations. Compact UI batches print almost nothing on
  success, while direct calls return the app's data. The gain is in time and in signal quality, not
  in raw output size.
- The authorization bug was invisible to the browser-only path: the UI has no control to delete
  someone else's todo. Only the direct path exercised the rule.
- Browser create-and-list varied widely (921–8,228 ms). It ran first in each pass, so this is probably
  browser/OS warm-up; it was not investigated.

Caveats: tokens are estimated as stdout bytes/4, not live LLM tokens. Invocations count CLI
processes, not model turns. There is one real app; the second, [vercel/next-learn](https://github.com/vercel/next-learn)
`dashboard/final-example` @ `bb255844` (MIT), was adopted and `doctor` passed with 7 actions
mapped to its server actions and `auth()`. It was not measured: it needs SSL Postgres, and the local
PGlite stand-in deadlocked on the app's own `/seed`. Tasks about rendering, layout, navigation
and "a user can reach this" still need the browser part; direct calls prove only the logic.

### Compact output (`--compact`, the agent tool's default)

When every `--expect` passes, the expectations are the proof and the action's output is left out;
failures keep everything. Same app, `--runs 5 --compact` (results:
`workbench-v2-benchmark-compact-2026-12-08.json`):

| Task                                     | Direct bytes (full) | Direct bytes (compact) | Change |
| ---------------------------------------- | ------------------: | ---------------------: | -----: |
| Create a todo, it is listed              |               1,223 |                    661 |   −46% |
| Blank title is rejected                  |                 461 |                    401 |   −13% |
| Another user can't see or delete my todo |               1,303 |                    900 |   −31% |

All 5/5 runs passed both ways. Wall times in this second run were higher for both paths (the
machine was busier: browser-only create-and-list 4,359 ms vs direct 1,452 ms), so compare speed
within a run, not across runs. A passing compact browser batch is still smaller (≈130 bytes):
direct checks win on speed and on rule bugs the UI can't reach, not on success-path size.
