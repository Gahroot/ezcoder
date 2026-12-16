import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SubAgentManager } from "../subagent-manager.js";
import { SubAgentStore } from "../subagent-store.js";
import type { RemoteWorkerSpawn } from "./remote-agent.js";
import { PLAY_GATE_MIN_VERSION, playGateNodeProblem } from "./remote-agent-nodes.js";
import { startFakeNode, type FakeNode } from "./__fixtures__/fake-node.js";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

/** The spawn options a manager hands to its remote worker factory (the start then fails on purpose). */
async function remoteSpawn(childEnv?: Record<string, string>): Promise<RemoteWorkerSpawn> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ez-play-remote-"));
  cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
  let captured: RemoteWorkerSpawn | undefined;
  const manager = new SubAgentManager({
    cwd: root,
    agents: [],
    getProvider: () => "openai",
    getModel: () => "gpt-test",
    subAgentDepth: 0,
    store: new SubAgentStore(path.join(root, "subagents")),
    sessionRootDir: path.join(root, "sessions"),
    ...(childEnv && { childEnv }),
    createRemoteWorker: (spawn) => {
      captured = spawn;
      throw new Error("captured");
    },
  });
  cleanups.push(() => manager.shutdownAll());
  await manager.spawn("remote", "task", undefined, { machine: "groot2" }).catch(() => undefined);
  if (!captured) throw new Error("no remote spawn");
  return captured;
}

async function fakeNode(version: string): Promise<FakeNode> {
  const node = await startFakeNode("groot2", { version });
  cleanups.push(() => node.close());
  return node;
}

describe("Play's gate on Fleet machines", () => {
  it("names the version a node needs", () => {
    expect(playGateNodeProblem("groot2", { version: "6.0.0" })).toContain(
      `${PLAY_GATE_MIN_VERSION} or newer`,
    );
    expect(playGateNodeProblem("groot2", { version: PLAY_GATE_MIN_VERSION })).toBeUndefined();
    expect(playGateNodeProblem("groot2", { version: "6.10.0" })).toBeUndefined();
    expect(playGateNodeProblem("groot2", { version: "" })).toContain("unknown version");
    expect(playGateNodeProblem("groot2", undefined)).toContain("unreachable");
  });

  it("a child below a Play job takes the gate marker along and refuses a node too old for it", async () => {
    const spawn = await remoteSpawn({ EZ_PLAY_JOB_GATE: "1" });
    expect(spawn.env).toEqual({ EZ_PLAY_JOB_GATE: "1" });
    expect(spawn.vetNode).toBeTypeOf("function");
    const old = await fakeNode("6.0.0");
    await expect(
      spawn.vetNode!({ name: "groot2", url: old.url, token: old.token }),
    ).rejects.toThrow(/can't enforce Play's safety gate.*ezcoder fleet update groot2/);
    const current = await fakeNode("6.3.1");
    await expect(
      spawn.vetNode!({ name: "groot2", url: current.url, token: current.token }),
    ).resolves.toBeUndefined();
  });

  it("other children start remotely as before", async () => {
    const spawn = await remoteSpawn();
    expect(spawn.env).toBeUndefined();
    expect(spawn.vetNode).toBeUndefined();
  });
});
