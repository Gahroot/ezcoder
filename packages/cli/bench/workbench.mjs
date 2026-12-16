import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { cpus, homedir, release } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const script = fileURLToPath(import.meta.url);
const root = fileURLToPath(new URL("../../..", import.meta.url));
const cli = join(root, "packages/cli/dist/workbench-cli.js");
const host = "127.0.0.1";
const timeoutMs = 45_000;
const open = { op: "open", path: "/" };
const snapshot = { op: "snapshot" };
const click = (role, name) => ({ op: "click", target: { role, name } });
const fill = (label, value) => ({ op: "fill", target: { label, exact: true }, value });
const check = (text) => ({ op: "assert", target: { text, exact: true } });

const review = {
  name: "renewal-review",
  expected: "Amber Supply — review approved",
  actions: [
    ["review.open", click("link", "Review Amber Supply")],
    ["review.note", fill("Reviewer note", "Confirmed coverage for the next period.")],
    ["review.approve", click("button", "Approve renewal")],
  ],
  inspectAfter: ["review.open"],
  render(path) {
    if (path === "/review/amber") {
      return `<h1>Amber Supply</h1>
        <p>Annual vendor renewal · Risk tier: standard</p>
        <p role="status" id="status">Pending review</p>
        <form>
          <label for="note">Reviewer note</label><textarea id="note" required></textarea>
          <button>Approve renewal</button>
        </form>
        <script>
          document.querySelector('form').onsubmit = (event) => {
            event.preventDefault();
            document.getElementById('status').textContent = 'Amber Supply — review approved';
            event.currentTarget.hidden = true;
          };
        </script>`;
    }
    if (path === "/") {
      return `<h1>Vendor renewal queue</h1>
        <ul><li>Amber Supply · Ready for review · <a href="/review/amber">Review Amber Supply</a></li>
        <li>Birch Services · Waiting for documentation</li></ul>`;
    }
  },
};

const calculation = {
  name: "return-calculation",
  expected: "Net annual return: $15,000",
  brokenResult: "Net annual return: $25,000",
  actions: [
    ["returns.capital", fill("Starting capital ($)", "250000")],
    ["returns.rate", fill("Gross annual rate (%)", "8")],
    ["returns.fee", fill("Annual fee (%)", "2")],
    ["returns.calculate", click("button", "Calculate return")],
  ],
  inspectAfter: [],
  render(path, broken) {
    if (path !== "/") return;
    return `<h1>Annual return worksheet</h1>
      <p>Estimate a one-year return, net of a fee assessed on starting capital.</p>
      <form>
        <label for="capital">Starting capital ($)</label><input id="capital" type="number" min="1" required>
        <label for="rate">Gross annual rate (%)</label><input id="rate" type="number" min="0" max="100" required>
        <label for="fee">Annual fee (%)</label><input id="fee" type="number" min="0" max="100" required>
        <button>Calculate return</button>
      </form>
      <p role="status" id="result">No estimate yet</p>
      <script>
        document.querySelector('form').onsubmit = (event) => {
          event.preventDefault();
          const read = (id) => document.getElementById(id).valueAsNumber;
          const net = read('capital') * (read('rate') ${broken ? "+" : "-"} read('fee')) / 100;
          document.getElementById('result').textContent =
            'Net annual return: ' + net.toLocaleString('en-US', {
              style: 'currency', currency: 'USD', maximumFractionDigits: 0,
            });
        };
      </script>`;
  },
};

async function serve(fixture, broken, run) {
  const server = createServer((req, res) => {
    const markup = req.method === "GET" && fixture.render(req.url, broken);
    if (!markup) return res.writeHead(404).end();
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy":
        "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'",
    });
    res.end(`<!doctype html><html lang="en"><meta charset="utf-8"><title>${fixture.name}</title>
      <style>
        body { font: 1rem/1.5 system-ui; max-width: 46rem; margin: 2rem auto; }
        label, button { display: block; margin-top: 0.75rem; }
      </style><main>${markup}</main></html>`);
  });
  try {
    await new Promise((ready, fail) => {
      server.once("error", fail);
      server.listen(0, host, ready);
    });
    return await run(`http://${host}:${server.address().port}`);
  } finally {
    if (server.listening) {
      await new Promise((done) => {
        server.close(done);
        server.closeAllConnections();
      });
    }
  }
}

async function browserWorker(url) {
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/, "Browser worker needs a loopback fixture URL");
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ headless: true, timeout: 15_000 });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.setDefaultTimeout(5_000);
    const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
    try {
      for await (const line of input) {
        let proof;
        let failure;
        for (const step of JSON.parse(line).steps) {
          try {
            const t = step.target;
            switch (step.op) {
              case "open": {
                const target = new URL(step.path, url);
                assert.equal(target.origin, url, "Navigation left the fixture origin");
                const res = await page.goto(target.href, { waitUntil: "domcontentloaded" });
                assert(res?.ok(), `Fixture navigation returned ${res?.status()}`);
                break;
              }
              case "click":
                await page.getByRole(t.role, { name: t.name, exact: true }).click();
                break;
              case "fill":
                await page.getByLabel(t.label, { exact: true }).fill(step.value);
                break;
              case "assert":
                await page.getByText(t.text, { exact: t.exact }).waitFor({ state: "visible" });
                break;
              case "snapshot":
                proof = await page.ariaSnapshot({ mode: "ai" });
                break;
              default:
                throw new Error(`Unknown browser step: ${step.op}`);
            }
          } catch (err) {
            failure = { ok: false, failedOp: step.op, error: err.name, message: err.message };
            break;
          }
        }
        process.stdout.write(`${JSON.stringify(failure ?? { ok: true, proof })}\n`);
        if (failure) break;
      }
    } finally {
      input.close();
    }
  } finally {
    await browser.close();
  }
}

function batchesFor(path, fixture, expected) {
  const end = [check(expected), snapshot];
  if (path === "workbench") {
    const actions = fixture.actions.map(([name, { value }]) => ({ op: "action", name, value }));
    return [{ steps: [open, ...actions, ...end] }];
  }
  if (path === "browser-batch") {
    return [{ steps: [open, ...fixture.actions.map(([, step]) => step), ...end] }];
  }
  const steps = [open, snapshot];
  for (const [name, step] of fixture.actions) {
    steps.push(step);
    if (fixture.inspectAfter.includes(name)) steps.push(snapshot);
  }
  return [...steps, ...end].map((step) => ({ steps: [step] }));
}

async function journey(
  path,
  fixture,
  url,
  cwd,
  env,
  expected = fixture.expected,
  shouldFail = false,
) {
  const workbench = path === "workbench";
  const batches = batchesFor(path, fixture, expected);
  const args = workbench
    ? [cli, "batch", "--url", url, "--compact"]
    : [script, "--browser-worker", url];
  const start = performance.now();
  const child = spawn(process.execPath, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
  let spawnError;
  child.on("error", (err) => (spawnError = err));
  child.stdin.on("error", (err) => (spawnError ??= err));
  const closed = new Promise((done) =>
    child.once("close", (code, signal) => done({ code, signal })),
  );
  let observationBytes = 0;
  const chunks = [];
  child.stdout.on("data", (chunk) => {
    observationBytes += chunk.length;
    if (workbench) chunks.push(chunk);
  });
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
  let timedOut = false;
  let killTimer;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill("SIGTERM");
    killTimer = setTimeout(() => child.kill("SIGKILL"), 3_000);
  }, timeoutMs);

  let result;
  let toolInvocations = 0;
  let inputBytes = 0;
  let exit;
  try {
    if (workbench) {
      toolInvocations++;
      const input = JSON.stringify(batches[0]);
      inputBytes += Buffer.byteLength(input);
      child.stdin.end(input);
    } else {
      const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
      try {
        const responses = lines[Symbol.asyncIterator]();
        for (const batch of batches) {
          toolInvocations++;
          const input = `${JSON.stringify(batch)}\n`;
          inputBytes += Buffer.byteLength(input);
          child.stdin.write(input);
          const { value, done } = await responses.next();
          if (done) break;
          result = JSON.parse(value);
          if (result.ok !== true) break;
        }
      } finally {
        lines.close();
      }
    }
  } finally {
    child.stdin.end();
    exit = await closed;
    clearTimeout(timer);
    clearTimeout(killTimer);
  }
  const elapsedMs = performance.now() - start;
  const where = `${fixture.name}/${path}`;
  assert(!timedOut, `${where} exceeded ${timeoutMs} ms`);
  assert(!spawnError && !exit.signal, `${where}: ${spawnError ?? exit.signal}\n${stderr}`);
  if (workbench) {
    try {
      result = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch (err) {
      throw new Error(`${where}: expected JSON on stdout (exit ${exit.code})\n${stderr}`, {
        cause: err,
      });
    }
    assert(Array.isArray(result?.observations), `${where}: missing Workbench observations`);
    const executed = batches[0].steps.length - Number(shouldFail);
    assert.equal(result.steps, executed, `${where}: did not complete the expected step count`);
    assert(
      result.observations.every(({ evidence }) => evidence !== "direct"),
      `${where}: used a shortcut`,
    );
    if (shouldFail) {
      const failed = result.observations.at(-1);
      assert.equal(failed.step, executed, `${where}: failed before the terminal assertion`);
      assert.equal(failed.op, "assert", `${where}: wrong step failed`);
      assert.equal(failed.evidence, "ui", `${where}: wrong evidence path`);
      assert.match(
        failed.error,
        /Timeout/i,
        `${where}: expected the visible assertion to time out`,
      );
    }
    assert.equal(
      result.proof,
      shouldFail ? "failed" : "ui-journey",
      `${where}: unexpected proof kind`,
    );
  }
  const expectedInvocations =
    shouldFail && path === "browser-inspect" ? batches.length - 1 : batches.length;
  assert.equal(toolInvocations, expectedInvocations, `${where}: unexpected invocation count`);
  assert.equal(
    result?.ok,
    !shouldFail,
    `${where}: unexpected result\n${JSON.stringify(result)}\n${stderr}`,
  );
  if (shouldFail && !workbench) {
    assert.equal(result.failedOp, "assert", `${where}: failed before the terminal assertion`);
    assert.equal(result.error, "TimeoutError", `${where}: expected a visible-text timeout`);
  }
  if (!shouldFail) {
    assert.equal(exit.code, 0, `${where}: exit status ${exit.code}\n${stderr}`);
    const observed = workbench
      ? result.observations.findLast((step) => step.op === "snapshot")?.result
      : result.proof;
    assert(
      typeof observed === "string" && observed.includes(expected),
      `${where}: outcome not in snapshot`,
    );
  }
  return {
    elapsedMs,
    inputBytes,
    observationBytes,
    wireBytes: inputBytes + observationBytes,
    toolInvocations,
  };
}

function installedBrowserPath() {
  const configured = process.env.PLAYWRIGHT_BROWSERS_PATH;
  if (configured === "0") return configured;
  if (configured) return resolve(process.env.INIT_CWD || process.cwd(), configured);
  const cache =
    process.platform === "darwin"
      ? join(homedir(), "Library", "Caches")
      : process.platform === "win32"
        ? process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local")
        : process.env.XDG_CACHE_HOME || join(homedir(), ".cache");
  return resolve(cache, "ms-playwright");
}

function runOrder(paths, index) {
  const offset = Math.floor(index / 2) % paths.length;
  const order = [...paths.slice(offset), ...paths.slice(0, offset)];
  return index % 2 ? order.reverse() : order;
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function summarize(rows, paths) {
  const metrics = ["elapsedMs", "inputBytes", "observationBytes", "wireBytes", "toolInvocations"];
  const summarizeMetrics = (samples) =>
    Object.fromEntries(metrics.map((m) => [m, median(samples.map((r) => r[m]))]));
  const medians = Object.fromEntries(
    paths.map((p) => [p, summarizeMetrics(rows.map((r) => r.runs[p]))]),
  );
  const pairedWorkbenchMinusBrowser = Object.fromEntries(
    paths.includes("workbench")
      ? paths
          .filter((p) => p !== "workbench")
          .map((p) => [
            p,
            summarizeMetrics(
              rows.map(({ runs }) =>
                Object.fromEntries(metrics.map((m) => [m, runs.workbench[m] - runs[p][m]])),
              ),
            ),
          ])
      : [],
  );
  return { medians, pairedWorkbenchMinusBrowser };
}

async function main() {
  const { values } = parseArgs({
    options: {
      "baseline-only": { type: "boolean" },
      iterations: { type: "string", default: "6" },
      help: { type: "boolean" },
    },
  });
  if (values.help) {
    console.log(
      "Usage: node packages/cli/bench/workbench.mjs [--baseline-only] [--iterations 1..12]",
    );
    return;
  }
  const iterations = Number(values.iterations);
  assert(
    Number.isInteger(iterations) && iterations >= 1 && iterations <= 12,
    "Use 1–12 iterations",
  );
  const baselineOnly = Boolean(values["baseline-only"]);
  const paths = baselineOnly
    ? ["browser-inspect", "browser-batch"]
    : ["browser-inspect", "workbench", "browser-batch"];
  if (!baselineOnly && !existsSync(cli)) {
    throw new Error("Build packages/cli/dist/workbench-cli.js first, or use --baseline-only");
  }

  // Keep CLI cwd, user config and browser profiles in a single disposable checkout-local tree.
  const cwd = await mkdtemp(join(root, ".wb-"));
  try {
    const config = join(cwd, ".ezcoder");
    const home = join(cwd, "home");
    const tmp = join(cwd, "tmp");
    await mkdir(config);
    await mkdir(home);
    await mkdir(tmp);
    const env = {
      PATH: process.env.PATH,
      ...(process.platform === "win32" ? { SystemRoot: process.env.SystemRoot } : {}),
      HOME: home,
      USERPROFILE: home,
      LOCALAPPDATA: home,
      APPDATA: home,
      XDG_CONFIG_HOME: home,
      XDG_DATA_HOME: home,
      XDG_CACHE_HOME: home,
      TMPDIR: tmp,
      TMP: tmp,
      TEMP: tmp,
      PLAYWRIGHT_BROWSERS_PATH: installedBrowserPath(),
      PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: "1",
    };
    const actions = Object.fromEntries(
      [review, calculation].flatMap((fixture) =>
        fixture.actions.map(([name, { value: _value, ...locatorAction }]) => [name, locatorAction]),
      ),
    );
    await writeFile(join(config, "workbench.json"), JSON.stringify({ version: 1, actions }));

    const pairs = [];
    const summary = {};
    for (const fixture of [review, calculation]) {
      await serve(fixture, false, async (url) => {
        const rows = [];
        for (let i = 0; i < iterations; i++) {
          const order = runOrder(paths, i);
          const runs = {};
          for (const path of order) runs[path] = await journey(path, fixture, url, cwd, env);
          rows.push({ workflow: fixture.name, iteration: i + 1, order, runs });
        }
        pairs.push(...rows);
        summary[fixture.name] = summarize(rows, paths);
      });
    }

    // First prove the broken UI is reachable and really renders the wrong value. Then ask
    // each path for the healthy value on that same fixture. Neither control is in the timing sample.
    const negativeControl = {
      workflow: calculation.name,
      expected: calculation.expected,
      displayed: calculation.brokenResult,
      paths: {},
    };
    await serve(calculation, true, async (url) => {
      for (const path of paths) {
        await journey(path, calculation, url, cwd, env, calculation.brokenResult);
        await journey(path, calculation, url, cwd, env, calculation.expected, true);
        negativeControl.paths[path] = { wrongValueVisible: true, healthyAssertionRejected: true };
      }
    });

    console.log(
      JSON.stringify(
        {
          mode: baselineOnly ? "baseline-only" : "comparison",
          node: process.version,
          platform: `${process.platform} ${release()} ${process.arch}`,
          cpu: cpus()[0]?.model,
          playwright: createRequire(import.meta.url)("playwright/package.json").version,
          iterations,
          pairs,
          summary,
          negativeControl,
        },
        null,
        2,
      ),
    );
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

try {
  if (process.argv[2] === "--browser-worker") await browserWorker(process.argv[3]);
  else await main();
} catch (err) {
  console.error(err);
  process.exitCode = 1;
}
