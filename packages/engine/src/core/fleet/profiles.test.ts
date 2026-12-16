import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { chooseNode, type NodeView } from "./fleet-scheduler.js";
import {
  expectedOf,
  formatExpected,
  jobProfileKey,
  longestFirst,
  ProfileStore,
  runSeconds,
} from "./profiles.js";
import type { NodeInfo } from "./protocol.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "ezf-prof-"));

describe("learned workload profiles", () => {
  it("records runs, keeps the last 10, and gives the median time and peak memory", () => {
    const dir = tmp();
    const store = new ProfileStore(dir, 0);
    const key = jobProfileKey("you/repo", "test", "pnpm test");
    expect(store.expected(key)).toBeUndefined();
    for (const s of [100, 10, 30]) store.record(key, { seconds: s, memoryGb: s / 10, node: "pc" });
    expect(store.expected(key)).toEqual({ seconds: 30, memoryGb: 10, runs: 3 });
    for (let i = 0; i < 12; i++) store.record(key, { seconds: 50 });
    const p = new ProfileStore(dir, 0).all()[key]!;
    expect(p.seconds).toHaveLength(10);
    expect(p.runs).toBe(15);
    expect(p.node).toBe("pc");
    expect(expectedOf(p)!.seconds).toBe(50);
  });

  it("survives a damaged file and ignores bad samples", () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, "profiles.json"), "{nope");
    const store = new ProfileStore(dir, 0);
    expect(store.all()).toEqual({});
    store.record("k", { seconds: Number.NaN });
    store.record("k", { seconds: -1 });
    expect(store.expected("k")).toBeUndefined();
    store.record("k", { seconds: 5 });
    expect(store.expected("k")?.seconds).toBe(5);
  });

  it("keys ad hoc commands by command, config jobs by name", () => {
    expect(jobProfileKey("p", "build", "x")).toBe("p|job:build");
    expect(jobProfileKey("p", "adhoc", "echo 1", true)).toMatch(/^p\|cmd:[0-9a-f]{12}$/);
    expect(jobProfileKey("p", "adhoc", "echo 1", true)).not.toBe(
      jobProfileKey("p", "adhoc", "echo 2", true),
    );
  });

  it("orders longest first, unknowns at 60 s, ties in queue order", () => {
    const t: Record<string, number | undefined> = { a: 10, b: 300, c: undefined, d: 300, e: 90 };
    expect(longestFirst(Object.keys(t), (k) => t[k])).toEqual(["b", "d", "e", "c", "a"]);
  });

  it("formats expectations and run times", () => {
    expect(formatExpected(40)).toBe("~40 s");
    expect(formatExpected(200)).toBe("~3 min");
    expect(formatExpected(9000)).toBe("~2.5 h");
    expect(runSeconds("2026-01-01T00:00:00Z", "2026-01-01T00:01:30Z")).toBe(90);
    expect(runSeconds(undefined, "2026-01-01T00:01:30Z")).toBeUndefined();
  });

  it("sends memory-hungry work to a node with that much free, without making it wait", () => {
    const view = (name: string, memoryFreeGb: number, slotsUsed = 0): NodeView => ({
      name,
      online: true,
      info: {
        name,
        cpus: 8,
        memoryGb: 64,
        memoryFreeGb,
        load: 0,
        slots: 4,
        slotsUsed,
        gpus: [],
        docker: true,
        labels: [],
      } as unknown as NodeInfo,
    });
    const nodes = [view("small", 4), view("big", 40, 2)];
    const plain = chooseNode({ takesSlot: true }, nodes);
    expect("node" in plain && plain.node.name).toBe("small");
    const hungry = chooseNode({ takesSlot: true, expectedMemoryGb: 12 }, nodes);
    expect("node" in hungry && hungry.node.name).toBe("big");
    const huge = chooseNode({ takesSlot: true, expectedMemoryGb: 100 }, nodes);
    expect("node" in huge && huge.node.name).toBe("small");
    const pressured = chooseNode({ takesSlot: true }, [
      { ...view("p", 40), info: { ...view("p", 40).info!, pressure: "low memory" } },
    ]);
    expect("wait" in pressured && pressured.wait).toMatch(/busy: low memory/);
  });
});
