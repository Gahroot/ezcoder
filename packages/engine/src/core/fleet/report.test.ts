import { describe, expect, it } from "vitest";
import type { NodeView } from "./fleet-scheduler.js";
import type { NodeInfo } from "./protocol.js";
import {
  buildFleetReport,
  formatFleetReport,
  parseSince,
  THIS_COMPUTER,
  type RunRecord,
} from "./report.js";

const T0 = Date.parse("2026-11-29T10:00:00Z");
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
const run = (o: Partial<RunRecord> & { machine: string }, start: number, dur: number, wait = 0) =>
  ({
    kind: "job",
    name: "test",
    state: "passed",
    createdAt: at(start - wait),
    dispatchedAt: at(start),
    startedAt: at(start),
    finishedAt: at(start + dur),
    lostOn: [],
    ...o,
  }) as RunRecord;
const node = (name: string, slots: number, extra: Partial<NodeInfo> = {}): NodeView => ({
  name,
  online: true,
  info: { name, slots, slotsUsed: 0, memoryGb: 32, memoryFreeGb: 20, ...extra } as NodeInfo,
});

describe("fleet report", () => {
  it("measures runs, waits, utilisation and recovery per machine", () => {
    const runs = [
      run({ machine: "pc" }, 0, 100),
      run({ machine: "pc" }, 0, 100),
      run({ machine: "mac", state: "failed", peakMemoryGb: 3.5 }, 50, 50, 50),
      run({ machine: "pc", lostOn: ["mac"] }, 100, 100, 20),
      { ...run({ machine: "mac", lostOn: ["mac"] }, 100, 0), state: "error", startedAt: undefined },
    ];
    const r = buildFleetReport({
      runs,
      nodes: [node("pc", 2), node("mac", 1)],
      sinceMs: 86_400_000,
      now: T0 + 3600_000,
    });
    expect(r.runs).toBe(5);
    expect(r.passed).toBe(3);
    expect(r.failed).toBe(1);
    expect(r.activeSeconds).toBe(200);
    const pc = r.machines.find((m) => m.name === "pc")!;
    expect(pc.busySeconds).toBe(300);
    expect(pc.utilization).toBeCloseTo(0.75);
    const mac = r.machines.find((m) => m.name === "mac")!;
    expect(mac.lost).toBe(2);
    expect(mac.peakMemoryGb).toBe(3.5);
    expect(r.recovered).toBe(1);
    expect(r.unrecovered).toBe(1);
    expect(r.wait.max).toBe(50);
    expect(r.advice.join("\n")).toMatch(/mac dropped work 2 times/);
    expect(r.advice.join("\n")).toMatch(/1 piece of lost work could not be moved/);
    const text = formatFleetReport(r);
    expect(text).toMatch(/pc: 3 runs, busy 5 min, 75% of 2 slots/);
    expect(text).toMatch(/Machine failures: 1 recovered on another machine, 1 not/);
  });

  it("advises more capacity only when work waited and every machine was busy", () => {
    const busy = Array.from({ length: 8 }, (_, i) => run({ machine: "pc" }, i * 50, 50, 120));
    const r = buildFleetReport({
      runs: busy,
      nodes: [node("pc", 1)],
      sinceMs: 86_400_000,
      now: T0 + 3600_000,
    });
    expect(r.advice[0]).toMatch(/waited for a free slot.*Another machine/);
    const calm = Array.from({ length: 8 }, (_, i) => run({ machine: "pc" }, i * 500, 50, 1));
    const c = buildFleetReport({
      runs: calm,
      nodes: [node("pc", 4)],
      sinceMs: 86_400_000,
      now: T0 + 7200_000,
    });
    expect(c.advice).toEqual(["No bottleneck found: the machines kept up with the work."]);
  });

  it("says so when nothing is paired, names pressure, and ignores old work", () => {
    const old = run({ machine: THIS_COMPUTER }, -200_000, 10);
    const r = buildFleetReport({ runs: [old], nodes: [], sinceMs: 3600_000, now: T0 });
    expect(r.runs).toBe(0);
    expect(r.advice[0]).toMatch(/No other machines are paired/);
    const p = buildFleetReport({
      runs: [],
      nodes: [node("pc", 2, { pressure: "low memory (1 GB free, keeps 2 GB for the machine)" })],
      sinceMs: 3600_000,
      now: T0,
    });
    expect(p.advice[0]).toMatch(/pc is taking no new work right now: low memory/);
  });

  it("counts only time when work existed, and names kinds readably", async () => {
    const { readableKey } = await import("./report.js");
    const runs = [run({ machine: "pc" }, 0, 100), run({ machine: "pc" }, 10_000, 100)];
    const r = buildFleetReport({
      runs,
      nodes: [node("pc", 1)],
      sinceMs: 86_400_000,
      now: T0 + 86_000_000,
    });
    expect(r.activeSeconds).toBe(200);
    expect(r.machines[0]!.utilization).toBeCloseTo(1);
    expect(readableKey("you/repo|job:test")).toBe("test (you/repo)");
    expect(readableKey("/home/me/proj|stage:lint")).toBe("stage lint (me/proj)");
  });

  it("parses --since", () => {
    expect(parseSince(undefined)).toBe(86_400_000);
    expect(parseSince("90m")).toBe(5_400_000);
    expect(parseSince("7d")).toBe(604_800_000);
    expect(() => parseSince("soon")).toThrow(/--since/);
  });
});
