import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBashTool } from "./bash.js";
import { ProcessManager } from "../core/process-manager.js";
import { localOperations } from "./operations.js";
import { LocalPressureGate, type BashLocalPressure } from "../core/local-pressure.js";
import { useFakeHome } from "../test-support/fake-home.js";

const GB = 1024 ** 3;
const PRINT_WORKERS = `node -e "console.log('workers=' + (process.env.VITEST_MAX_WORKERS ?? 'unset'))"`;

let restoreHome: (() => void) | undefined;
let tmpHome: string;
let pm: ProcessManager;

beforeEach(async () => {
  tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), "bash-pressure-home-"));
  restoreHome = useFakeHome(tmpHome);
  pm = new ProcessManager();
  // "Never override" would hide the share if the runner's env set these.
  vi.stubEnv("VITEST_MAX_WORKERS", undefined);
});

afterEach(async () => {
  pm.shutdownAll();
  vi.unstubAllEnvs();
  restoreHome?.();
  await fs.rm(tmpHome, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

function pressure(freeGb: number, deps: { maxWaitMs?: number } = {}): BashLocalPressure {
  return {
    gate: new LocalPressureGate({
      availableBytes: () => freeGb * GB,
      totalBytes: () => 32 * GB,
      cpuCount: () => 8,
      cacheMs: 0,
      pollMs: 10,
      settleMs: 0,
      maxWaitMs: deps.maxWaitMs ?? 60_000,
    }),
    getSettings: () => ({ enabled: true, reserveGb: 2 }),
  };
}

function bash(localPressure?: BashLocalPressure) {
  return createBashTool(
    os.tmpdir(),
    pm,
    localOperations,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    localPressure,
  );
}

function ctx(signal = new AbortController().signal, onUpdate?: (u: unknown) => void) {
  return { signal, toolCallId: "t", onUpdate } as Parameters<
    ReturnType<typeof createBashTool>["execute"]
  >[1];
}

describe("bash local limits", () => {
  it("are off unless the host passes them", async () => {
    const result = await bash().execute({ command: PRINT_WORKERS }, ctx());
    expect(result).toContain("workers=unset");
  });

  it("injects a worker share and tracks the foreground PID", async () => {
    const track = vi.spyOn(pm, "trackForeground");
    const untrack = vi.spyOn(pm, "untrackForeground");
    const result = await bash(pressure(8)).execute({ command: PRINT_WORKERS }, ctx());
    expect(result).toContain("workers=6");
    expect(track).toHaveBeenCalledWith(expect.any(Number));
    expect(untrack).toHaveBeenCalledWith(track.mock.calls[0]![0]);
  });

  it("passes the worker share to background commands", async () => {
    const start = vi
      .spyOn(pm, "start")
      .mockResolvedValue({ id: "x", pid: 1, logFile: "x.log", wakeArmed: false });
    await bash(pressure(8)).execute({ command: "npm test", run_in_background: true }, ctx());
    expect(start.mock.calls[0]![4]).toMatchObject({ VITEST_MAX_WORKERS: "6" });
  });

  it("lets read-only commands skip the gate", async () => {
    const result = await bash(pressure(0.5)).execute({ command: "echo hi" }, ctx());
    expect(result).toMatch(/^Exit code: 0\nhi/);
  });

  it("does not run a command after the longest wait", async () => {
    const updates: unknown[] = [];
    const result = await bash(pressure(0.5, { maxWaitMs: 60 })).execute(
      { command: PRINT_WORKERS },
      ctx(undefined, (u) => updates.push(u)),
    );
    expect(result).toMatch(/^Not run: this machine has been low on memory .*\(0\.5 GB free\)/);
    expect(result).not.toContain("workers=");
    expect(updates[0]).toMatchObject({
      type: "bash_progress",
      output: expect.stringContaining("low on memory (0.5 GB free, keeping 2.0 GB free)"),
    });
  });

  it("stops waiting when the call is aborted", async () => {
    const controller = new AbortController();
    const pending = bash(pressure(0.5)).execute({ command: PRINT_WORKERS }, ctx(controller.signal));
    setTimeout(() => controller.abort(), 50);
    expect(await pending).toMatch(/^Exit code: CANCELLED/);
  });
});
