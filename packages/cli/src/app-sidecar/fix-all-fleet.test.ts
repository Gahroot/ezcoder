import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { SubAgentSnapshot } from "@prestyj/engine/internal/core/subagent-manager.js";
import type { FleetJob } from "@prestyj/engine/internal/core/fleet/types.js";
import type { CheckResult, FixCheck } from "./fix-all-checks.js";
import {
  createFleetFix,
  fleetCheckScript,
  parseFleetCheckLog,
  retryWithContext,
  runFixChecksOnFleet,
  type FleetChecksDeps,
  type FleetFixDeps,
} from "./fix-all-fleet.js";

const ROOT = "/repo/wt";
const LOCAL = { reply: "fixed here", error: null, planSubmitted: false };

const snap = (over: Partial<SubAgentSnapshot>): SubAgentSnapshot => ({
  agent_id: "a1",
  task_name: "t",
  state: "completed",
  started_at: 0,
  updated_at: 0,
  elapsed_ms: 0,
  turn_count: 1,
  tool_use_count: 0,
  token_usage: { input: 0, output: 0 },
  ...over,
});

function fixDeps(over: Partial<FleetFixDeps> = {}) {
  const calls: string[] = [];
  const deps: FleetFixDeps = {
    pickNode: async () => "groot-pc",
    root: async () => ROOT,
    spawn: async (name, task, opts) => {
      calls.push(`spawn ${opts.machine} ${opts.cwd} ${task}`);
      return { agent_id: "a1" };
    },
    wait: async () => ({
      timed_out: false,
      agents: [snap({ output: "fixed on node" })],
    }),
    interrupt: async () => {
      calls.push("interrupt");
    },
    local: async (text) => {
      calls.push(`local ${text}`);
      return LOCAL;
    },
    log: () => {},
    ...over,
  };
  return { deps, calls };
}

describe("fleet fix", () => {
  it("runs the fix on the node and says where", async () => {
    const { deps, calls } = fixDeps();
    const where: string[] = [];
    const r = await createFleetFix(deps).prompt("fix it", "Title", (n) => where.push(n));
    expect(r).toEqual({ reply: "fixed on node", error: null, planSubmitted: false });
    expect(calls).toEqual([`spawn groot-pc ${ROOT} fix it`]);
    expect(where).toEqual(["groot-pc"]);
  });

  it("fixes here when no node can take it", async () => {
    const { deps, calls } = fixDeps({ pickNode: async () => undefined });
    const where: string[] = [];
    expect(await createFleetFix(deps).prompt("fix it", "T", (n) => where.push(n))).toBe(LOCAL);
    expect(calls).toEqual(["local fix it"]);
    expect(where).toEqual([]);
  });

  it("fixes here when the spawn throws, or the agent never got going", async () => {
    const thrown = fixDeps({
      spawn: async () => {
        throw new Error("node refused");
      },
    });
    expect(await createFleetFix(thrown.deps).prompt("fix it", "T")).toBe(LOCAL);
    expect(thrown.calls).toEqual(["local fix it"]);

    const dead = fixDeps({
      wait: async () => ({
        timed_out: false,
        agents: [snap({ state: "failed", turn_count: 0, error: "lost" })],
      }),
    });
    expect(await createFleetFix(dead.deps).prompt("fix it", "T")).toBe(LOCAL);
  });

  it("a failure after it worked is the fix's error", async () => {
    const { deps } = fixDeps({
      wait: async () => ({
        timed_out: false,
        agents: [snap({ state: "failed", turn_count: 2, error: "provider down" })],
      }),
    });
    const r = await createFleetFix(deps).prompt("fix it", "T");
    expect(r.error).toBe("provider down");
  });

  it("abort interrupts the agent on the node", async () => {
    let release!: () => void;
    const { deps, calls } = fixDeps({
      wait: () =>
        new Promise((resolve) => {
          release = () => resolve({ timed_out: false, agents: [snap({ state: "interrupted" })] });
        }),
    });
    const fix = createFleetFix(deps);
    const pending = fix.prompt("fix it", "T");
    await new Promise((r) => setTimeout(r, 0));
    fix.abort();
    const r = await pending;
    release();
    expect(r.error).toBe("Stopped.");
    expect(calls).toContain("interrupt");
  });

  it("a retry on a fresh agent carries the first ask; here after a node fix too", async () => {
    let node: string | undefined = "groot-pc";
    const { deps, calls } = fixDeps({ pickNode: async () => node });
    const fix = createFleetFix(deps);
    await fix.prompt("fix it", "T");
    node = undefined;
    await fix.prompt("checks failed", "T");
    expect(calls[1]).toBe(`local ${retryWithContext("fix it", "checks failed")}`);
    // A fix that ran here keeps its own conversation for the retry.
    fix.reset();
    await fix.prompt("fix 2", "T2");
    await fix.prompt("retry 2", "T2");
    expect(calls.slice(2)).toEqual(["local fix 2", "local retry 2"]);
  });
});

const checks: FixCheck[] = [
  { label: "lint", command: "pnpm lint", language: "typescript" },
  { label: "test", command: "pnpm test", language: "typescript", dir: "app" },
];

const job = (over: Partial<FleetJob>): FleetJob =>
  ({
    id: "f1",
    name: "fix-checks",
    kind: "custom",
    project: ROOT,
    projectKey: "repo",
    git: "",
    sha: "abc",
    command: "",
    timeoutMinutes: 30,
    state: "queued",
    createdAt: "",
    updatedAt: "",
    ...over,
  }) as FleetJob;

function checkDeps(states: Partial<FleetJob>[], log: string, over: Partial<FleetChecksDeps> = {}) {
  const calls: string[] = [];
  const localResult: CheckResult = { ok: true };
  let served = false;
  const deps: FleetChecksDeps = {
    pickNode: async () => "groot-pc",
    fleet: {
      run: async (_cwd, _name, opts) => {
        calls.push(`run ${opts.node} ${opts.includeUncommitted}`);
        return { job: job({}) };
      },
      get: async () => job(states.length > 1 ? states.shift()! : states[0]!),
      cancel: async () => {
        calls.push("cancel");
      },
      logs: async () => {
        if (served) return "";
        served = true;
        return log;
      },
    },
    setup: async () => [],
    build: () => null,
    local: async () => {
      calls.push("local");
      return localResult;
    },
    log: () => {},
    pollMs: 1,
    ...over,
  };
  return { deps, calls };
}

const dispatched = { node: "groot-pc", remoteId: "r1" };
const LOG_FAIL = [
  "@@EZFIX check 0 start",
  "ok",
  "@@EZFIX check 0 end 0",
  "@@EZFIX check 1 start",
  "FAIL app.test.ts",
  "@@EZFIX check 1 end 1",
  "",
].join("\n");

describe("fleet checks", () => {
  it("run as one job on the node and report the failing check", async () => {
    const { deps, calls } = checkDeps(
      [
        { state: "running", ...dispatched },
        { state: "failed", ...dispatched },
      ],
      LOG_FAIL,
    );
    const seen: string[] = [];
    const r = await runFixChecksOnFleet(
      deps,
      ROOT,
      checks,
      new AbortController().signal,
      (i, c, where) => seen.push(`${i} ${c.command} ${where}`),
    );
    expect(calls).toEqual(["run groot-pc true"]);
    expect(r).toEqual({
      ok: false,
      command: "pnpm test (in app)",
      tail: "FAIL app.test.ts",
      timedOut: false,
      aborted: false,
    });
    expect(seen).toEqual(["0 pnpm lint groot-pc", "1 pnpm test groot-pc"]);
  });

  it("pass when the job passes", async () => {
    const { deps } = checkDeps([{ state: "passed", ...dispatched }], "");
    expect(await runFixChecksOnFleet(deps, ROOT, checks, new AbortController().signal)).toEqual({
      ok: true,
    });
  });

  it("run here with no node", async () => {
    const { deps, calls } = checkDeps([{ state: "passed" }], "", {
      pickNode: async () => undefined,
    });
    await runFixChecksOnFleet(deps, ROOT, checks, new AbortController().signal);
    expect(calls).toEqual(["local"]);
  });

  it("run here when the job can't start or fails outside the checks", async () => {
    const refused = checkDeps([], "", {});
    refused.deps.fleet.run = async () => {
      throw new Error("no paired node");
    };
    await runFixChecksOnFleet(refused.deps, ROOT, checks, new AbortController().signal);
    expect(refused.calls).toEqual(["local"]);

    const lost = checkDeps([{ state: "error", summary: "node lost", ...dispatched }], "");
    await runFixChecksOnFleet(lost.deps, ROOT, checks, new AbortController().signal);
    expect(lost.calls).toEqual(["run groot-pc true", "local"]);

    // Setup failed on the node (exit 90): no check failed, so it's the fleet's problem.
    const setup = checkDeps(
      [{ state: "failed", ...dispatched }],
      "@@EZFIX setup 0 start\nERR_PNPM\n@@EZFIX setup 0 end 1\n",
    );
    await runFixChecksOnFleet(setup.deps, ROOT, checks, new AbortController().signal);
    expect(setup.calls).toEqual(["run groot-pc true", "local"]);
  });

  it("cancel the job on stop", async () => {
    const stop = new AbortController();
    const { deps, calls } = checkDeps([{ state: "running", ...dispatched }], "");
    deps.fleet.logs = async () => {
      stop.abort();
      return "";
    };
    const r = await runFixChecksOnFleet(deps, ROOT, checks, stop.signal);
    expect(r).toMatchObject({ ok: false, aborted: true });
    expect(calls).toEqual(["run groot-pc true", "cancel"]);
  });
});

describe("fleet check script", () => {
  it("parses marked parts", () => {
    const parts = parseFleetCheckLog(LOG_FAIL);
    expect(parts.map((p) => [p.kind, p.index, p.code, p.output])).toEqual([
      ["check", 0, 0, "ok"],
      ["check", 1, 1, "FAIL app.test.ts"],
    ]);
  });

  it.skipIf(process.platform === "win32")(
    "runs in order, builds once and re-runs a failing check, stops at a failure",
    () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ez-fleet-checks-"));
      try {
        fs.mkdirSync(path.join(dir, "app"));
        const script = fleetCheckScript(
          [{ label: "setup", command: "echo installed > installed", language: "bash" }],
          [
            { label: "a", command: "test -f built && echo a-ok", language: "bash" },
            { label: "b", command: "echo b-out; exit 3", language: "bash", dir: "app" },
            { label: "c", command: "echo never", language: "bash" },
          ],
          [{ label: "build", command: "touch built", language: "bash" }, null, null],
        );
        let out = "";
        let code = 0;
        try {
          out = execFileSync("bash", ["-c", script], { cwd: dir, encoding: "utf8" });
        } catch (error) {
          const e = error as { stdout: string; status: number };
          out = e.stdout;
          code = e.status;
        }
        expect(code).toBe(1);
        const parts = parseFleetCheckLog(out);
        expect(parts.map((p) => `${p.kind} ${p.index} ${p.code}`)).toEqual([
          "setup 0 0",
          "check 0 1",
          "build 0 0",
          "recheck 0 0",
          "check 1 3",
        ]);
        expect(parts[4]?.output).toContain("b-out");
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});
