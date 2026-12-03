import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  defaultReserveBytes,
  LocalPressureGate,
  notRunMessage,
  waitingMessage,
  workerShare,
  type LocalPressureDeps,
  type WaitStatus,
} from "./local-pressure.js";

const GB = 1024 ** 3;

// The host running these tests may already set these (e.g. VITEST_MAX_WORKERS),
// and the gate never overrides an existing value: clear them for each test.
beforeEach(() => {
  for (const key of ["VITEST_MAX_WORKERS", "CARGO_BUILD_JOBS", "PYTEST_XDIST_AUTO_NUM_WORKERS"]) {
    vi.stubEnv(key, undefined);
  }
});
afterEach(() => {
  vi.unstubAllEnvs();
});

/** A gate on fake timers whose free memory the test sets. */
function makeGate(deps: Partial<LocalPressureDeps> = {}) {
  const memory = { free: 1 * GB };
  const availableBytes = vi.fn(() => memory.free);
  const gate = new LocalPressureGate({
    availableBytes,
    totalBytes: () => 32 * GB,
    cpuCount: () => 8,
    now: () => Date.now(),
    cacheMs: 0,
    pollMs: 1_000,
    settleMs: 5_000,
    maxWaitMs: 60_000,
    ...deps,
  });
  return { gate, memory, availableBytes };
}

const ON = { enabled: true, reserveGb: 2 };

describe("LocalPressureGate memory gate", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("starts at once when memory is above the reserve", async () => {
    const { gate, memory } = makeGate();
    memory.free = 8 * GB;
    await expect(gate.acquire({ settings: ON })).resolves.toEqual({ ok: true, waitedMs: 0 });
  });

  it("never waits when switched off", async () => {
    const { gate, availableBytes } = makeGate();
    const result = await gate.acquire({ settings: { enabled: false } });
    expect(result.ok).toBe(true);
    expect(availableBytes).not.toHaveBeenCalled();
  });

  it("waits while memory is low, reports progress, then releases", async () => {
    const { gate, memory } = makeGate();
    const updates: WaitStatus[] = [];
    let settled = false;
    const done = gate
      .acquire({ settings: ON, onWait: (status) => updates.push(status) })
      .then((result) => {
        settled = true;
        return result;
      });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(settled).toBe(false);
    expect(updates[0]).toMatchObject({ freeBytes: 1 * GB, reserveBytes: 2 * GB, ahead: 0 });
    expect(waitingMessage(updates[0]!)).toBe(
      "Waiting to start: this machine is low on memory (1.0 GB free, keeping 2.0 GB free)",
    );
    memory.free = 4 * GB;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(settled).toBe(true);
    await expect(done).resolves.toMatchObject({ ok: true });
  });

  it("releases waiters first come first served with a settle gap between starts", async () => {
    const { gate, memory } = makeGate();
    const started: Array<[string, number]> = [];
    const t0 = Date.now();
    const run = (name: string) =>
      gate.acquire({ settings: ON }).then(() => started.push([name, Date.now() - t0]));
    const all = Promise.all([run("a"), run("b"), run("c")]);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(started).toEqual([]);
    memory.free = 8 * GB;
    for (let i = 0; i < 30 && started.length < 3; i++) await vi.advanceTimersByTimeAsync(500);
    await all;
    expect(started.map(([name]) => name)).toEqual(["a", "b", "c"]);
    expect(started[1]![1] - started[0]![1]).toBeGreaterThanOrEqual(5_000);
    expect(started[2]![1] - started[1]![1]).toBeGreaterThanOrEqual(5_000);
    // A newcomer inside the settle gap queues too, even with memory to spare.
    let late = false;
    void gate.acquire({ settings: ON }).then(() => (late = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(late).toBe(false);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(late).toBe(true);
  });

  it("gives up after the longest wait with a clear message", async () => {
    const { gate } = makeGate();
    const done = gate.acquire({ settings: ON });
    await vi.advanceTimersByTimeAsync(60_000);
    const result = await done;
    expect(result).toMatchObject({ ok: false, reason: "timeout", freeBytes: 1 * GB });
    expect(notRunMessage(1.2 * GB, 10 * 60_000)).toBe(
      "Not run: this machine has been low on memory for 10 minutes (1.2 GB free). Stop a " +
        "background process you no longer need (task_stop), try again later, or run it on " +
        "another machine with the fleet tool.",
    );
  });

  it("stops waiting when aborted and lets the next waiter go", async () => {
    const { gate, memory } = makeGate();
    const controller = new AbortController();
    const first = gate.acquire({ settings: ON, signal: controller.signal });
    let secondDone = false;
    const second = gate.acquire({ settings: ON }).then((r) => {
      secondDone = true;
      return r;
    });
    await vi.advanceTimersByTimeAsync(1_500);
    controller.abort();
    await expect(first).resolves.toEqual({ ok: false, reason: "aborted" });
    memory.free = 8 * GB;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(secondDone).toBe(true);
    await expect(second).resolves.toMatchObject({ ok: true });
  });

  it("caches the memory reading", () => {
    const { gate, availableBytes } = makeGate({ cacheMs: 2_000 });
    gate.freeBytes();
    gate.freeBytes();
    expect(availableBytes).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(2_000);
    gate.freeBytes();
    expect(availableBytes).toHaveBeenCalledTimes(2);
  });
});

describe("reserve and worker share", () => {
  it("keeps max(2 GB, min(6 GB, 15% of memory)) free by default", () => {
    expect(defaultReserveBytes(8 * GB)).toBe(2 * GB);
    expect(defaultReserveBytes(32 * GB)).toBeCloseTo(4.8 * GB);
    expect(defaultReserveBytes(128 * GB)).toBe(6 * GB);
    const { gate } = makeGate();
    expect(gate.reserveBytes({ enabled: true })).toBeCloseTo(4.8 * GB);
    expect(gate.reserveBytes({ enabled: true, reserveGb: 3 })).toBe(3 * GB);
  });

  it("splits CPUs between running commands, clamped to 1..cpus-2", () => {
    expect(workerShare(8, 1)).toBe(6);
    expect(workerShare(8, 2)).toBe(4);
    expect(workerShare(8, 3)).toBe(2);
    expect(workerShare(8, 20)).toBe(1);
    expect(workerShare(2, 1)).toBe(1);
    expect(workerShare(1, 1)).toBe(1);
  });

  it("counts foreground and background commands until they end", () => {
    const { gate } = makeGate();
    const a = gate.startCommand();
    expect(gate.workerEnv({})).toMatchObject({ VITEST_MAX_WORKERS: "6" });
    const b = gate.startCommand();
    expect(gate.runningCommands()).toBe(2);
    expect(gate.workerEnv({}).VITEST_MAX_WORKERS).toBe("4");
    let alive = true;
    b.toBackground(() => alive);
    expect(gate.runningCommands()).toBe(2);
    a.release();
    expect(gate.runningCommands()).toBe(1);
    alive = false;
    expect(gate.runningCommands()).toBe(0);
  });

  it("never overrides a variable that is already set", () => {
    const { gate } = makeGate();
    gate.startCommand();
    const env = gate.workerEnv({ VITEST_MAX_WORKERS: "2" });
    expect(env.VITEST_MAX_WORKERS).toBeUndefined();
    expect(env.CARGO_BUILD_JOBS).toBe("6");
    vi.stubEnv("CARGO_BUILD_JOBS", "3");
    try {
      expect(gate.workerEnv({}).CARGO_BUILD_JOBS).toBeUndefined();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
