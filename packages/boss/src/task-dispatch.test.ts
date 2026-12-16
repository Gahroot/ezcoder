import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EzBoss } from "./orchestrator.js";
import { tasksStore, type BossTask } from "./tasks-store.js";
import type { Worker } from "./worker.js";
import type * as ModCli from "@prestyj/cli";

const storage = vi.hoisted(() => ({ agentDir: "" }));
vi.mock("@prestyj/cli", async (load) => ({
  ...(await load<typeof ModCli>()),
  getAppPaths: () => ({ agentDir: storage.agentDir }),
}));
vi.mock("./audio.js", () => ({ playDoneAudio: vi.fn(), playReadyAudio: vi.fn() }));
vi.mock("./logger.js", () => ({ log: vi.fn() }));

describe("RF-029 Boss task dispatch", () => {
  beforeEach(async () => {
    storage.agentDir = await fs.mkdtemp(path.join(process.cwd(), ".boss-dispatch-"));
    await tasksStore.reset();
  });
  afterEach(async () => {
    await fs.rm(storage.agentDir, { recursive: true, force: true });
  });

  async function persisted(): Promise<BossTask[]> {
    const plan = await fs.readFile(path.join(storage.agentDir, "boss", "plan.json"), "utf8");
    return JSON.parse(plan).tasks;
  }

  function setup() {
    const boss = new EzBoss({
      bossProvider: "openai",
      bossModel: "gpt-6.2-sol",
      workerProvider: "openai",
      workerModel: "gpt-6.2-sol",
      projects: [],
    });
    let status: "idle" | "working" = "idle";
    const dispatches: { task: string; status: string }[] = [];
    const worker = {
      newSession: vi.fn(async () => {}),
      getStatus: () => status,
      getMessagesRef: () => [],
      prompt: vi.fn(async () => {
        status = "working";
        for (const row of await persisted()) {
          if (row.status === "in_progress") dispatches.push({ task: row.id, status: row.status });
        }
      }),
    };
    boss["workers"].set("alpha", worker as unknown as Worker);
    boss["running"] = true;
    boss["runCompaction"] = vi.fn(async () => {});
    boss["bossAgent"] = {
      setSignal: vi.fn(),
      prompt: async function* () {},
      getMessages: () => [],
    } as unknown as EzBoss["bossAgent"];
    const complete = async (finalText: string) => {
      status = "idle";
      boss["queue"].push({
        kind: "worker_turn_complete",
        summary: {
          project: "alpha",
          cwd: storage.agentDir,
          status,
          finalText,
          toolsUsed: [],
          turnIndex: 1,
          timestamp: new Date().toISOString(),
        },
      });
      await boss["runIteration"]();
    };
    return { boss, worker, complete, dispatches };
  }

  it("claims automatic tasks durably, records completion, and never redispatches done IDs", async () => {
    const { boss, worker, complete, dispatches } = setup();
    const first = await tasksStore.add({ project: "alpha", title: "First", description: "manual" });
    const second = await tasksStore.add({
      project: "alpha",
      title: "Second",
      description: "queued",
    });
    const [sent, duplicate] = await Promise.all([
      boss.dispatchTaskById(first.id),
      boss.dispatchTaskById(first.id),
    ]);
    expect(sent.ok).toBe(true);
    expect(duplicate.ok).toBe(false);
    await complete("Status: DONE");
    expect(await persisted()).toMatchObject([
      { id: first.id, status: "done", resultSummary: "Status: DONE" },
      { id: second.id, status: "in_progress" },
    ]);
    await complete("Status: DONE");
    expect(await persisted()).toMatchObject([
      { id: first.id, status: "done" },
      { id: second.id, status: "done", resultSummary: "Status: DONE" },
    ]);
    expect(await boss.dispatchTaskById(second.id)).toMatchObject({ ok: false });
    expect(worker.prompt).toHaveBeenCalledTimes(2);
    expect(dispatches).toEqual([
      { task: first.id, status: "in_progress" },
      { task: second.id, status: "in_progress" },
    ]);
  });

  it("records auto-dispatched failures without immediately retrying them", async () => {
    const { boss, worker, complete } = setup();
    const first = await tasksStore.add({ project: "alpha", title: "First", description: "manual" });
    const second = await tasksStore.add({
      project: "alpha",
      title: "Second",
      description: "queued",
    });
    await boss.dispatchTaskById(first.id);
    await complete("Status: DONE");
    await complete("Status: BLOCKED");
    expect(await persisted()).toMatchObject([
      { id: first.id, status: "done" },
      { id: second.id, status: "blocked", resultSummary: "Status: BLOCKED" },
    ]);
    expect(worker.prompt).toHaveBeenCalledTimes(2);
  });

  it("blocks a claimed task if worker setup fails, without announcing a dispatch", async () => {
    const { boss, worker, complete } = setup();
    const first = await tasksStore.add({ project: "alpha", title: "First", description: "manual" });
    const second = await tasksStore.add({
      project: "alpha",
      title: "Second",
      description: "queued",
      fresh: true,
    });
    worker.newSession.mockRejectedValueOnce(new Error("worker setup failed"));
    await boss.dispatchTaskById(first.id);
    await complete("Status: DONE");
    expect(await persisted()).toMatchObject([
      { id: first.id, status: "done" },
      { id: second.id, status: "blocked", notes: "Dispatch failed: worker setup failed" },
    ]);
    expect(worker.prompt).toHaveBeenCalledTimes(1);
    expect(boss["pendingAutoChainNotices"]).toEqual([]);
  });
});
