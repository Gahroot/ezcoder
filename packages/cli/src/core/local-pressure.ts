// Local limits for the commands agents run through the bash tool. One gate per
// Node process, so every session in the shared app daemon shares it:
//
// - Memory gate: a command that is not read-only waits to start while this
//   machine is short of memory, released one at a time (first come, first
//   served) with a settle gap so each start's memory use shows up before the
//   next. After a long wait it is not run at all.
// - Worker share: parallel test runners get an env hint so they split the
//   CPUs between the agent commands running at once instead of each taking
//   every core.
//
// Off unless the host wires it in (tools/index.ts from a real session), so
// unit tests never wait on the real machine's memory.
import os from "node:os";
import { availableMemoryBytes } from "./fleet/node/info.js";

const GB = 1024 ** 3;

/** User settings (settings.json `localMemoryGate`, `localMemoryReserveGb`). */
export interface LocalPressureSettings {
  /** Hold commands back while memory is low. Default on. */
  enabled: boolean;
  /** GB to keep free; unset uses {@link defaultReserveBytes}. */
  reserveGb?: number;
}

export interface LocalPressureDeps {
  /** Memory the system can hand out now, in bytes. */
  availableBytes: () => number;
  totalBytes: () => number;
  cpuCount: () => number;
  now: () => number;
  /** Resolves after `ms`, or early once `signal` aborts. */
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** How long a memory reading is reused. */
  cacheMs: number;
  /** How often a waiting command checks again. */
  pollMs: number;
  /** Gap after a waiting command is released before the next may start. */
  settleMs: number;
  /** Longest a command waits before it is not run. */
  maxWaitMs: number;
}

export interface WaitStatus {
  freeBytes: number;
  reserveBytes: number;
  waitedMs: number;
  /** Commands queued ahead of this one. */
  ahead: number;
}

export type GateResult =
  | { ok: true; waitedMs: number }
  | { ok: false; reason: "aborted" }
  | { ok: false; reason: "timeout"; freeBytes: number; waitedMs: number };

/** Keep max(2 GB, min(6 GB, 15% of memory)) free. */
export function defaultReserveBytes(totalBytes: number): number {
  return Math.max(2 * GB, Math.min(6 * GB, totalBytes * 0.15));
}

export function formatGb(bytes: number): string {
  return `${(bytes / GB).toFixed(1)} GB`;
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

/**
 * Env vars that cap a tool's parallel workers, each verified in the tool's
 * own docs: vitest 4 (`VITEST_MAX_WORKERS`), cargo `build.jobs`
 * (`CARGO_BUILD_JOBS`), pytest-xdist `-n auto` (`PYTEST_XDIST_AUTO_NUM_WORKERS`).
 */
export const WORKER_ENV_VARS = [
  "VITEST_MAX_WORKERS",
  "CARGO_BUILD_JOBS",
  "PYTEST_XDIST_AUTO_NUM_WORKERS",
] as const;

/** clamp(floor(cpus / running), 1, max(1, cpus - 2)). */
export function workerShare(cpuCount: number, runningCommands: number): number {
  const cpus = Math.max(1, Math.floor(cpuCount));
  const share = Math.floor(cpus / Math.max(1, runningCommands));
  return Math.min(Math.max(share, 1), Math.max(1, cpus - 2));
}

/** A running agent command, counted until it ends. */
export interface CommandHandle {
  /** The command ended. */
  release(): void;
  /** The command now runs in the background; count it while `isRunning()`. */
  toBackground(isRunning: () => boolean): void;
}

interface Waiter {
  reserveBytes: number;
}

export class LocalPressureGate {
  private readonly deps: LocalPressureDeps;
  private reading?: { bytes: number; at: number };
  private readonly queue: Waiter[] = [];
  private lastReleaseAt = -Infinity;
  private readonly foreground = new Set<object>();
  private readonly background = new Set<() => boolean>();

  constructor(deps: Partial<LocalPressureDeps> = {}) {
    this.deps = {
      availableBytes: availableMemoryBytes,
      totalBytes: () => os.totalmem(),
      cpuCount: () => os.availableParallelism?.() ?? (os.cpus().length || 1),
      now: () => Date.now(),
      sleep: defaultSleep,
      cacheMs: 2_000,
      pollMs: 3_000,
      settleMs: 5_000,
      maxWaitMs: 10 * 60_000,
      ...deps,
    };
  }

  get maxWaitMs(): number {
    return this.deps.maxWaitMs;
  }

  /** Available memory, read at most once per `cacheMs`. */
  freeBytes(): number {
    const now = this.deps.now();
    if (!this.reading || now - this.reading.at >= this.deps.cacheMs) {
      this.reading = { bytes: this.deps.availableBytes(), at: now };
    }
    return this.reading.bytes;
  }

  reserveBytes(settings: LocalPressureSettings): number {
    return settings.reserveGb !== undefined && settings.reserveGb >= 0
      ? settings.reserveGb * GB
      : defaultReserveBytes(this.deps.totalBytes());
  }

  /**
   * Wait until this command may start. Starts at once when nobody is queued
   * and memory is above the reserve; otherwise queues behind earlier
   * commands. `onWait` is called on each check that does not release it.
   */
  async acquire(opts: {
    settings: LocalPressureSettings;
    signal?: AbortSignal;
    onWait?: (status: WaitStatus) => void;
  }): Promise<GateResult> {
    if (!opts.settings.enabled) return { ok: true, waitedMs: 0 };
    const reserveBytes = this.reserveBytes(opts.settings);
    const settled = this.deps.now() - this.lastReleaseAt >= this.deps.settleMs;
    if (this.queue.length === 0 && settled && this.freeBytes() >= reserveBytes) {
      return { ok: true, waitedMs: 0 };
    }
    const waiter: Waiter = { reserveBytes };
    this.queue.push(waiter);
    const startedAt = this.deps.now();
    const leave = () => {
      const index = this.queue.indexOf(waiter);
      if (index >= 0) this.queue.splice(index, 1);
    };
    for (;;) {
      if (opts.signal?.aborted) {
        leave();
        return { ok: false, reason: "aborted" };
      }
      const now = this.deps.now();
      const waitedMs = now - startedAt;
      const free = this.freeBytes();
      const head = this.queue[0] === waiter;
      const settled = now - this.lastReleaseAt >= this.deps.settleMs;
      if (head && settled && free >= reserveBytes) {
        leave();
        this.lastReleaseAt = now;
        return { ok: true, waitedMs };
      }
      if (waitedMs >= this.deps.maxWaitMs) {
        leave();
        return { ok: false, reason: "timeout", freeBytes: free, waitedMs };
      }
      opts.onWait?.({
        freeBytes: free,
        reserveBytes,
        waitedMs,
        ahead: this.queue.indexOf(waiter),
      });
      const untilSettled = this.lastReleaseAt + this.deps.settleMs - now;
      const nap =
        head && free >= reserveBytes && untilSettled > 0
          ? untilSettled
          : Math.min(this.deps.pollMs, this.deps.maxWaitMs - waitedMs);
      await this.deps.sleep(Math.max(1, nap), opts.signal);
    }
  }

  /** Count a command that is starting now; release it when it ends. */
  startCommand(): CommandHandle {
    const key = {};
    this.foreground.add(key);
    return {
      release: () => {
        this.foreground.delete(key);
      },
      toBackground: (isRunning) => {
        this.foreground.delete(key);
        this.background.add(isRunning);
      },
    };
  }

  /** Agent commands running right now in this process. */
  runningCommands(): number {
    for (const isRunning of this.background) {
      let alive: boolean;
      try {
        alive = isRunning();
      } catch {
        alive = false;
      }
      if (!alive) this.background.delete(isRunning);
    }
    return this.foreground.size + this.background.size;
  }

  /**
   * Worker caps to add to a command's env, sized for the commands running
   * now (call after {@link startCommand}). A variable already set in `env`
   * or this process's environment is left alone.
   */
  workerEnv(env: Record<string, string | undefined>): Record<string, string> {
    const share = String(workerShare(this.deps.cpuCount(), this.runningCommands()));
    const out: Record<string, string> = {};
    for (const key of WORKER_ENV_VARS) {
      if (env[key] === undefined && process.env[key] === undefined) out[key] = share;
    }
    return out;
  }
}

let shared: LocalPressureGate | undefined;

/** The process-wide gate shared by every session in this process. */
export function getLocalPressureGate(): LocalPressureGate {
  shared ??= new LocalPressureGate();
  return shared;
}

/** What the bash tool needs from its host to apply local limits. */
export interface BashLocalPressure {
  gate: LocalPressureGate;
  getSettings: () => LocalPressureSettings;
}

export function waitingMessage(status: WaitStatus): string {
  return status.freeBytes < status.reserveBytes
    ? `Waiting to start: this machine is low on memory (${formatGb(status.freeBytes)} free, ` +
        `keeping ${formatGb(status.reserveBytes)} free)`
    : `Waiting to start: letting earlier commands' memory use show up first` +
        (status.ahead > 0 ? ` (${status.ahead} ahead)` : "");
}

export function notRunMessage(freeBytes: number, waitedMs: number): string {
  const minutes = Math.round(waitedMs / 60_000);
  return (
    `Not run: this machine has been low on memory for ${minutes} minute${minutes === 1 ? "" : "s"} ` +
    `(${formatGb(freeBytes)} free). Stop a background process you no longer need (task_stop), ` +
    `try again later, or run it on another machine with the fleet tool.`
  );
}
