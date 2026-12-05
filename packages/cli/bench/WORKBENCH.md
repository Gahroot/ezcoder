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
