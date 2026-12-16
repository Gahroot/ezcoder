import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { NodeInfo } from "@prestyj/engine/internal/core/fleet/protocol.js";
import type { FleetNodeEntry } from "@prestyj/engine/internal/core/fleet/remote-agent-nodes.js";
import type { SubAgentSnapshot } from "@prestyj/engine/internal/core/subagent-manager.js";
import {
  parsePlayEvidence,
  pickPlayNode,
  playFleetFreeSlots,
  probePlayNodes,
  runPlacedCoder,
  type PlayRemoteSession,
} from "./fleet-coder.js";

let tmp: string;
let nodesFile: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "play-fleet-"));
  nodesFile = path.join(tmp, "nodes.json");
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

function pair(...names: string[]): void {
  fs.writeFileSync(
    nodesFile,
    JSON.stringify({
      version: 1,
      nodes: names.map((name) => ({ name, url: `http://${name}:7377`, token: "t", labels: [] })),
    }),
  );
}

function info(over: Partial<NodeInfo> = {}): NodeInfo {
  return {
    version: "6.3.1",
    slots: 4,
    slotsUsed: 0,
    load: 0.1,
    modelAuth: true,
    modelProviders: ["anthropic", "openai"],
    ...over,
  } as NodeInfo;
}

const probeWith =
  (infos: Record<string, NodeInfo | undefined>) =>
  async (node: FleetNodeEntry): Promise<NodeInfo | undefined> =>
    infos[node.name];

describe("probePlayNodes / pickPlayNode", () => {
  it("skips machines too old for Play's gate, without the provider, full or unreachable", async () => {
    pair("old", "nologin", "full", "down", "good", "best");
    const probe = probeWith({
      old: info({ version: "6.0.0" }),
      nologin: info({ modelProviders: ["glm"] }),
      full: info({ slotsUsed: 4 }),
      down: undefined,
      good: info({ slotsUsed: 3 }),
      best: info({ slotsUsed: 1 }),
    });
    const view = await probePlayNodes({ nodesFile, probe, provider: "anthropic" });
    expect(view.usable.map((p) => p.node.name)).toEqual(["best", "good"]);
    const why = Object.fromEntries(view.skipped.map((s) => [s.name, s.reason]));
    expect(why.old).toContain("can't enforce Play's safety gate");
    expect(why.old).toContain("ezcoder fleet update old");
    expect(why.nologin).toContain("not signed in to anthropic");
    expect(why.full).toContain("full");
    expect(why.down).toBe("unreachable");
    // Capacity counts the free slots of machines that could take the coder.
    expect(await playFleetFreeSlots({ nodesFile, probe, provider: "anthropic" })).toBe(3 + 1);
    expect(await playFleetFreeSlots({ nodesFile, probe })).toBe(3 + 1 + 4);
  });

  it("picks the machine with the most free slots when the repository can be rebuilt there", async () => {
    pair("a", "b");
    const probe = probeWith({ a: info({ slotsUsed: 3 }), b: info() });
    const pick = await pickPlayNode(tmp, { nodesFile, probe, sourceReady: async () => true });
    expect(pick.node).toBe("b");
  });

  it("stays here with no machines, no pushed history, or no usable machine", async () => {
    const ready = async () => true;
    expect(await pickPlayNode(tmp, { nodesFile, sourceReady: ready })).toEqual({
      reason: "no Fleet machines are paired",
    });
    pair("a");
    const probe = probeWith({ a: info() });
    const unpushed = await pickPlayNode(tmp, { nodesFile, probe, sourceReady: async () => false });
    expect(unpushed.node).toBeUndefined();
    expect(unpushed.reason).toContain("origin remote");
    const old = await pickPlayNode(tmp, {
      nodesFile,
      probe: probeWith({ a: info({ version: "5.45.0" }) }),
      sourceReady: ready,
    });
    expect(old.node).toBeUndefined();
    expect(old.reason).toContain("can't enforce Play's safety gate");
  });
});

function snapshot(over: Partial<SubAgentSnapshot>): SubAgentSnapshot {
  return {
    agent_id: "r1",
    state: "completed",
    turn_count: 1,
    tool_use_count: 0,
    ...over,
  } as SubAgentSnapshot;
}

function fakeSession(opts: {
  spawnError?: string;
  results?: SubAgentSnapshot[];
}): PlayRemoteSession & { spawned: Array<{ task: string; machine: string; cwd: string }> } {
  const spawned: Array<{ task: string; machine: string; cwd: string }> = [];
  const results = [...(opts.results ?? [])];
  let interrupted = false;
  return {
    spawned,
    async spawn(_label, task, options) {
      if (opts.spawnError) throw new Error(opts.spawnError);
      spawned.push({ task, ...options });
      return { agent_id: "r1" };
    },
    async wait() {
      if (interrupted) return { timed_out: false, agents: [snapshot({ state: "interrupted" })] };
      const next = results.shift() ?? snapshot({ state: "running" });
      if (next.state === "running") await new Promise((r) => setTimeout(r, 5));
      return { timed_out: next.state === "running", agents: [next] };
    },
    async interrupt() {
      interrupted = true;
    },
  };
}

describe("runPlacedCoder", () => {
  const base = {
    cwd: "/wt",
    label: "Play: job",
    remotePrompt: (m: string) => `remote on ${m}`,
    abortLocal: () => {},
  };

  it("runs on the machine and returns its answer and where it ran", async () => {
    const session = fakeSession({
      results: [snapshot({ state: "running" }), snapshot({ output: "Done." })],
    });
    const placed: Array<string | null> = [];
    let local = 0;
    const r = await runPlacedCoder({
      ...base,
      session,
      node: "groot2",
      runLocal: async () => {
        local++;
        return { ok: true };
      },
      onPlaced: (m) => placed.push(m),
      waitSliceMs: 1,
    }).done;
    expect(r).toEqual({ ok: true, answer: "Done.", machine: "groot2" });
    expect(session.spawned).toEqual([{ task: "remote on groot2", machine: "groot2", cwd: "/wt" }]);
    expect(placed).toEqual(["groot2"]);
    expect(local).toBe(0);
  });

  it("runs here when the machine refuses the start or fails before its first turn", async () => {
    for (const session of [
      fakeSession({ spawnError: "Machine too old" }),
      fakeSession({ results: [snapshot({ state: "failed", turn_count: 0, error: "gone" })] }),
    ]) {
      const placed: Array<string | null> = [];
      const r = await runPlacedCoder({
        ...base,
        session,
        node: "groot2",
        runLocal: async () => ({ ok: true, answer: "here" }),
        onPlaced: (m) => placed.push(m),
      }).done;
      expect(r.ok).toBe(true);
      expect(r.machine).toBeUndefined();
      expect(r.fellBack).toContain("groot2 couldn't start it");
      expect(placed.at(-1)).toBeNull();
    }
  });

  it("reports a remote failure after work started (no second run here)", async () => {
    let local = 0;
    const r = await runPlacedCoder({
      ...base,
      session: fakeSession({
        results: [snapshot({ state: "failed", turn_count: 3, error: "model error" })],
      }),
      node: "groot2",
      runLocal: async () => {
        local++;
        return { ok: true };
      },
    }).done;
    expect(r).toMatchObject({ ok: false, error: "model error", machine: "groot2" });
    expect(local).toBe(0);
  });

  it("stops the remote coder on abort", async () => {
    const session = fakeSession({ results: [] });
    const run = runPlacedCoder({
      ...base,
      session,
      node: "groot2",
      runLocal: async () => ({ ok: true }),
      waitSliceMs: 1,
    });
    await new Promise((r) => setTimeout(r, 20));
    run.abort("the job is cancelled");
    const r = await run.done;
    expect(r).toMatchObject({ ok: false, error: "the job is cancelled", machine: "groot2" });
  });

  it("runs here with no machine", async () => {
    const session = fakeSession({});
    const r = await runPlacedCoder({
      ...base,
      session,
      node: undefined,
      runLocal: async () => ({ ok: true, answer: "here" }),
    }).done;
    expect(r).toEqual({ ok: true, answer: "here" });
    expect(session.spawned).toEqual([]);
  });
});

describe("parsePlayEvidence", () => {
  it("reads the last play-evidence block and ignores bad JSON", () => {
    const one = '```play-evidence\n{"summary":"first"}\n```';
    const two = '```play-evidence\n{"summary":"second"}\n```';
    expect(parsePlayEvidence(`Done.\n${one}\ntext\n${two}`)).toEqual({ summary: "second" });
    expect(parsePlayEvidence("```play-evidence\n{not json}\n```")).toBeNull();
    expect(parsePlayEvidence("no block")).toBeNull();
    expect(parsePlayEvidence(undefined)).toBeNull();
  });
});
