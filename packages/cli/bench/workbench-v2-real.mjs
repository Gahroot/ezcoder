#!/usr/bin/env node
/**
 * Workbench v2 on a real open-source app: browser-only UI batches (A) vs direct app actions (B).
 *
 * Prepared app (see bench/WORKBENCH.md, "Workbench v2 on real apps"):
 *   passport/todos-express-password @ 0505c28e (Unlicense) cloned to --app-dir, `npm install`,
 *   `npm install -D tsx`, `ezcoder-workbench adopt`, actions mapped to services/todos.js and
 *   services/users.js (the same functions routes/index.js and routes/auth.js call).
 *
 * Usage (after building packages/cli):
 *   node packages/cli/bench/workbench-v2-real.mjs \
 *     [--app-dir /tmp/wb-bench/todos-express] [--port 4101] [--runs 5] [--compact] \
 *     [--out ~/.ezcoder/goals/ezfleet/workbench-v2-benchmark-2026-12-08.json] [--no-bugs]
 *
 * It starts the app itself (one server, loopback, fresh ephemeral EZ_WORKBENCH_SANDBOX_KEY), runs
 * 3 tasks x N runs both ways with alternating order, then injects one service-layer bug at a time
 * (restarting the server), measures time to a failing signal both ways, reverts and stops the server.
 * Timings are wall time of child CLI processes; bytes are stdout bytes (tokens ~ bytes/4).
 */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const appDir = path.resolve(opt("app-dir", "/tmp/wb-bench/todos-express"));
const port = Number(opt("port", "4101"));
const runs = Math.max(1, Math.min(20, Number(opt("runs", "5"))));
const out = path.resolve(
  opt("out", path.join(homedir(), ".ezcoder/goals/ezfleet/workbench-v2-benchmark-2026-12-08.json")),
);
const withBugs = !args.includes("--no-bugs");
// --compact: direct calls/states print the agent-sized result (expectations passed => no output).
const compactDirect = args.includes("--compact");
const cli = fileURLToPath(new URL("../dist/workbench-cli.js", import.meta.url));
const origin = `http://127.0.0.1:${port}`;
const key = randomBytes(32).toString("hex");
const env = { ...process.env, EZ_WORKBENCH_SANDBOX_KEY: key, NODE_ENV: "development" };

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length
    ? s.length % 2
      ? s[(s.length - 1) / 2]
      : (s[s.length / 2 - 1] + s[s.length / 2]) / 2
    : null;
};

function run(rawArgv, input) {
  // "--keep-output": this call's value is needed later, so it is read in full.
  const keep = rawArgv.includes("--keep-output");
  let argv = rawArgv.filter((a) => a !== "--keep-output");
  if (compactDirect && (argv[0] === "call" || argv[0] === "state" || argv[0] === "workflow")) {
    if (keep) {
      const i = argv.indexOf("--expect");
      if (i >= 0) argv = [...argv.slice(0, i), ...argv.slice(i + 2)];
    }
    argv = [...argv, "--compact"];
  }
  return new Promise((resolve) => {
    const started = performance.now();
    const child = spawn(process.execPath, [cli, ...argv], { cwd: appDir, env });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    if (input !== undefined) child.stdin.end(input);
    else child.stdin.end();
    child.on("close", (code) => {
      let json;
      try {
        json = JSON.parse(stdout);
      } catch {
        json = undefined;
      }
      resolve({
        code,
        ms: performance.now() - started,
        bytes: Buffer.byteLength(stdout),
        json,
        stdout,
        stderr,
      });
    });
  });
}

let server;
async function startServer() {
  server = spawn(process.execPath, ["--import", "tsx", "./bin/www"], {
    cwd: appDir,
    env: { ...env, PORT: String(port) },
    stdio: "ignore",
  });
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${origin}/`)).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("App did not start");
}
async function stopServer() {
  if (!server) return;
  const done = new Promise((r) => server.once("exit", r));
  server.kill("SIGTERM");
  await done;
  server = undefined;
}

const uid = (p) => `${p}${randomBytes(4).toString("hex")}`;
const TODO = { role: "textbox", name: "What needs to be done?" };
const signupSteps = (user) => [
  { op: "open", path: "/signup" },
  { op: "fill", target: { label: "Username" }, value: user },
  { op: "fill", target: { label: "Password" }, value: "pw-bench-1" },
  { op: "click", target: { role: "button", name: "Sign up" } },
];
const addSteps = (title) => [
  { op: "fill", target: TODO, value: title },
  { op: "press", target: TODO, key: "Enter" },
];
const batch = (steps) =>
  run(["batch", "--url", origin, "--compact", "--require-journey"], JSON.stringify({ steps }));
const browserOk = (r) => r.code === 0 && r.json?.proof === "ui-journey";
const signal = (r) =>
  r.json?.error?.message ??
  r.json?.failed?.error ??
  r.json?.steps?.find?.((s) => s.ok === false)?.error ??
  JSON.stringify(r.json?.expectations?.filter((e) => !e.ok) ?? r.json ?? r.stderr).slice(0, 200);

/** Each path returns { ok, calls: [cliResult], note? }. */
const tasks = {
  "create-and-list": {
    description: "Signed-in user adds a todo and it is listed (1 item left).",
    browser: async () => {
      const r = await batch([
        ...signupSteps(uid("a")),
        ...addSteps("Buy milk"),
        { op: "assert", target: { text: "Buy milk", exact: true } },
        { op: "assert", target: { text: "1 item left", exact: true } },
      ]);
      return { ok: browserOk(r), calls: [r] };
    },
    direct: async () => {
      const s = uid("s");
      const a = await run([
        "session",
        "start",
        s,
        "--url",
        origin,
        "--login",
        "auth.signup",
        "--input",
        JSON.stringify({ username: s, password: "pw-bench-1" }),
      ]);
      const w = await run([
        "workflow",
        "run",
        "bench-create-list",
        "--url",
        origin,
        "--session",
        s,
      ]);
      await run(["session", "end", s]);
      return { ok: a.code === 0 && w.code === 0 && w.json?.ok === true, calls: [a, w] };
    },
  },
  "validation-rejects-blank": {
    description: "A blank title is rejected; a following real todo makes exactly 1 item.",
    browser: async () => {
      const r = await batch([
        ...signupSteps(uid("a")),
        ...addSteps("   "),
        ...addSteps("Real todo"),
        { op: "assert", target: { text: "Real todo", exact: true } },
        { op: "assert", target: { text: "1 item left", exact: true } },
      ]);
      return { ok: browserOk(r), calls: [r] };
    },
    direct: async () => {
      const s = uid("s");
      const a = await run([
        "session",
        "start",
        s,
        "--url",
        origin,
        "--login",
        "auth.signup",
        "--input",
        JSON.stringify({ username: s, password: "pw-bench-1" }),
      ]);
      const c = await run([
        "call",
        "todos.create",
        "--url",
        origin,
        "--session",
        s,
        "--input",
        '{"title":"   "}',
      ]);
      await run(["session", "end", s]);
      return {
        ok: a.code === 0 && c.code === 1 && c.json?.error?.code === "validation",
        calls: [a, c],
      };
    },
  },
  "other-user-isolation": {
    description: "Another user cannot see or delete my todo.",
    // Browser-only can show list isolation, but has no control to delete someone else's todo.
    browser: async () => {
      const r = await batch([
        ...signupSteps(uid("a")),
        ...addSteps("Owner secret"),
        { op: "assert", target: { text: "1 item left", exact: true } },
        { op: "click", target: { role: "button", name: "Sign out" } },
        ...signupSteps(uid("b")),
        ...addSteps("Mine only"),
        { op: "assert", target: { text: "Mine only", exact: true } },
        { op: "assert", target: { text: "1 item left", exact: true } },
      ]);
      return {
        ok: browserOk(r),
        calls: [r],
        note: "checks visibility only; cannot attempt a cross-user delete",
      };
    },
    direct: async () => {
      const x = uid("x");
      const y = uid("y");
      const login = (s) =>
        run([
          "session",
          "start",
          s,
          "--url",
          origin,
          "--login",
          "auth.signup",
          "--input",
          JSON.stringify({ username: s, password: "pw-bench-1" }),
        ]);
      const a = await login(x);
      const c = await run([
        "call",
        "todos.create",
        "--url",
        origin,
        "--session",
        x,
        "--input",
        '{"title":"Owner secret"}',
        "--expect",
        "/id exists",
        "--keep-output",
      ]);
      const b = await login(y);
      const id = c.json?.output?.id ?? 0;
      const d = await run([
        "call",
        "todos.delete",
        "--url",
        origin,
        "--session",
        y,
        "--input",
        JSON.stringify({ id }),
      ]);
      const l = await run([
        "state",
        "todos.list",
        "--url",
        origin,
        "--session",
        x,
        "--expect",
        "/todos length== 1",
      ]);
      await run(["session", "end", x]);
      await run(["session", "end", y]);
      const ok =
        [a, c, b, l].every((r) => r.code === 0) &&
        d.code === 1 &&
        d.json?.error?.code === "not_found";
      return { ok, calls: [a, c, b, d, l] };
    },
  },
};

function summarize(samples) {
  const pick = (f) => median(samples.map(f));
  return {
    medianMs: Math.round(pick((s) => s.ms)),
    medianBytes: pick((s) => s.bytes),
    estTokens: Math.round(pick((s) => s.bytes) / 4),
    invocations: pick((s) => s.invocations),
    passes: samples.filter((s) => s.ok).length,
    runs: samples.length,
  };
}

async function measure(fn) {
  const started = performance.now();
  const r = await fn();
  return {
    ok: r.ok,
    ms: Math.round(performance.now() - started),
    bytes: r.calls.reduce((n, c) => n + c.bytes, 0),
    invocations: r.calls.length,
    proofs: r.calls.map((c) => c.json?.proof ?? c.json?.summary?.proof ?? null),
    signal: r.ok ? undefined : signal(r.calls.find((c) => c.code !== 0) ?? r.calls.at(-1)),
    note: r.note,
  };
}

const BUGS = [
  {
    name: "blank-title-accepted",
    file: "services/todos.js",
    from: "if (trimmed === '') { throw new ValidationError('Title is required.'); }",
    to: "if (trimmed === '\\u0000') { throw new ValidationError('Title is required.'); }",
    task: "validation-rejects-blank",
  },
  {
    name: "delete-ignores-owner",
    file: "services/todos.js",
    from: "db.run('DELETE FROM todos WHERE id = ? AND owner_id = ?', [ id, ownerId ]",
    to: "db.run('DELETE FROM todos WHERE id = ? OR owner_id = ?', [ id, ownerId ]",
    task: "other-user-isolation",
  },
];

async function main() {
  const pkg = JSON.parse(await readFile(path.join(appDir, "package.json"), "utf8"));
  const wfDir = path.join(appDir, ".ezcoder/workbench/workflows");
  await mkdir(wfDir, { recursive: true });
  await writeFile(
    path.join(wfDir, "bench-create-list.json"),
    JSON.stringify({
      steps: [
        {
          call: "todos.create",
          input: { title: "Buy milk" },
          save: "created",
          expect: ["/id exists"],
        },
        { call: "todos.list", save: "list" },
        { assert: ['/list/todos/0/title == "Buy milk"', "/list/activeCount == 1"] },
      ],
    }),
  );
  const report = {
    generatedAt: new Date().toISOString(),
    machine: `${process.platform} ${process.arch}, Node ${process.version}`,
    app: {
      name: pkg.name,
      url: "https://github.com/passport/todos-express-password",
      commit: "0505c28e2295ec2c642dc9e8e0f6107e7ba0f8aa",
      license: "Unlicense",
      dir: appDir,
    },
    runsPerTask: runs,
    notMeasured: [
      {
        app: "vercel/next-learn dashboard/final-example",
        url: "https://github.com/vercel/next-learn",
        commit: "bb2558441a6673ab76c89914c25018bffa27a2ba",
        license: "MIT",
        adopted: true,
        doctor:
          "pass (7 actions mapped to authenticate/createInvoice/deleteInvoice/fetch* and auth())",
        reason:
          "Needs SSL Postgres. The local stand-in (PGlite via pglite-socket behind a TLS shim) deadlocked on the app's own /seed route (sql.begin + Promise.all across a 10-connection pool; 2-3 min then CONNECT_TIMEOUT), so login could not be verified within the time box. Homebrew postgresql@17 on this Mac is broken and no system changes were allowed.",
      },
    ],
    tasks: {},
    proofRules: {},
    bugs: [],
  };
  await startServer();
  try {
    for (const [name, task] of Object.entries(tasks)) {
      const samples = { browser: [], direct: [] };
      for (let i = 0; i < runs; i++) {
        const order = i % 2 ? ["direct", "browser"] : ["browser", "direct"];
        for (const way of order) samples[way].push(await measure(task[way]));
      }
      report.tasks[name] = {
        description: task.description,
        browserOnly: { ...summarize(samples.browser), samples: samples.browser },
        direct: { ...summarize(samples.direct), samples: samples.direct },
      };
      process.stderr.write(
        `${name}: browser ${JSON.stringify(summarize(samples.browser))} direct ${JSON.stringify(summarize(samples.direct))}\n`,
      );
    }
    // Proof rules: direct output never claims ui-journey; calls-only workflow fails --require-journey.
    const s = uid("p");
    await run([
      "session",
      "start",
      s,
      "--url",
      origin,
      "--login",
      "auth.signup",
      "--input",
      JSON.stringify({ username: s, password: "pw-bench-1" }),
    ]);
    const strict = await run([
      "workflow",
      "run",
      "bench-create-list",
      "--url",
      origin,
      "--session",
      s,
      "--require-journey",
    ]);
    await run(["session", "end", s]);
    const directOutputs = Object.values(report.tasks).flatMap((t) =>
      t.direct.samples.flatMap((x) => x.proofs),
    );
    report.proofRules = {
      callsOnlyWorkflowRequireJourneyExit: strict.code,
      callsOnlyWorkflowProofs: strict.json?.summary ?? null,
      directRunsReportingUiJourney: directOutputs.filter((p) => p === "ui-journey").length,
      directProofsSeen: [...new Set(directOutputs)],
    };
    await writeFile(out, JSON.stringify(report, null, 2));

    if (withBugs) {
      for (const bug of BUGS) {
        const file = path.join(appDir, bug.file);
        const original = await readFile(file, "utf8");
        if (original.split(bug.from).length !== 2)
          throw new Error(`Bug anchor not found once: ${bug.name}`);
        try {
          await writeFile(file, original.replace(bug.from, bug.to));
          await stopServer();
          const restart = performance.now();
          await startServer();
          const restartMs = Math.round(performance.now() - restart);
          const browser = await measure(tasks[bug.task].browser);
          const direct = await measure(tasks[bug.task].direct);
          report.bugs.push({
            bug: bug.name,
            task: bug.task,
            serverRestartMs: restartMs,
            browserOnly: {
              failed: !browser.ok,
              msToSignal: browser.ms,
              bytes: browser.bytes,
              signal: browser.signal ?? "passed (bug not detected)",
            },
            direct: {
              failed: !direct.ok,
              msToSignal: direct.ms,
              bytes: direct.bytes,
              signal: direct.signal ?? "passed (bug not detected)",
            },
          });
        } finally {
          await writeFile(file, original);
          await stopServer();
          await startServer();
        }
        await writeFile(out, JSON.stringify(report, null, 2));
      }
      // Healthy again after revert.
      report.afterRevert = Object.fromEntries(
        await Promise.all(
          BUGS.map(async (b) => [b.task, (await measure(tasks[b.task].direct)).ok]),
        ),
      );
    }
  } finally {
    await stopServer();
  }
  await mkdir(path.dirname(out), { recursive: true });
  await writeFile(out, JSON.stringify(report, null, 2));
  console.log(
    JSON.stringify(
      {
        ok: true,
        out,
        tasks: Object.fromEntries(
          Object.entries(report.tasks).map(([k, v]) => [
            k,
            {
              browserOnly: { ...v.browserOnly, samples: undefined },
              direct: { ...v.direct, samples: undefined },
            },
          ]),
        ),
        proofRules: report.proofRules,
        bugs: report.bugs,
        afterRevert: report.afterRevert,
      },
      null,
      1,
    ),
  );
}

main().catch(async (error) => {
  await stopServer();
  console.error(error);
  process.exit(1);
});
