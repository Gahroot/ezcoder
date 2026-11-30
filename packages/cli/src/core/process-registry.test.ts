import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProcessManager } from "./process-manager.js";
import {
  ProcessRegistry,
  parseProcStatStartTime,
  parsePsLstart,
  sweepOrphanedProcesses,
  type ReadSignatures,
} from "./process-registry.js";

let dir: string;

beforeEach(async () => {
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), "ez-proc-registry-"));
});

afterEach(async () => {
  await fsp.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** A fake process table: pid → start-time signature. */
function table(rows: Record<number, string>): ReadSignatures {
  return async (pids) => {
    const out = new Map<number, string>();
    for (const pid of pids) if (rows[pid] !== undefined) out.set(pid, rows[pid]!);
    return out;
  };
}

function writeHostFile(
  hostPid: number,
  entries: Array<{ pid: number; command: string; signature: string | null }>,
  hostSignature: string | null = "host-start",
): string {
  const file = path.join(dir, `${hostPid}.json`);
  fs.writeFileSync(file, JSON.stringify({ hostPid, hostSignature, entries }));
  return file;
}

function readHostFile(hostPid: number): {
  hostSignature: string | null;
  entries: Array<{ pid: number; command: string; signature: string | null }>;
} {
  return JSON.parse(fs.readFileSync(path.join(dir, `${hostPid}.json`), "utf-8"));
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe("ProcessRegistry", () => {
  it("records a process with its start signature and deletes the file once empty", async () => {
    // Arrange
    const registry = new ProcessRegistry({
      dir,
      hostPid: 100,
      readSignatures: table({ 100: "host-start", 4242: "sig-4242" }),
    });

    // Act
    registry.add(4242, "npm run dev");
    await flush();

    // Assert
    expect(readHostFile(100)).toEqual({
      hostPid: 100,
      hostSignature: "host-start",
      entries: [{ pid: 4242, command: "npm run dev", signature: "sig-4242" }],
    });
    registry.remove(4242);
    expect(fs.existsSync(path.join(dir, "100.json"))).toBe(false);
  });

  it("does not resurrect an entry removed while its signature was being read", async () => {
    const registry = new ProcessRegistry({ dir, hostPid: 100, readSignatures: table({}) });
    registry.add(4242, "pytest");
    registry.remove(4242);
    await flush();
    expect(registry.pids()).toEqual([]);
    expect(fs.existsSync(path.join(dir, "100.json"))).toBe(false);
  });
});

describe("ProcessManager registry wiring", () => {
  it("registers background and foreground commands and forgets them on exit", async () => {
    // Arrange
    const registry = new ProcessRegistry({ dir, hostPid: 100, readSignatures: table({}) });
    const killProcessTree = vi.fn();
    const manager = new ProcessManager({ bgDir: dir, registry, killProcessTree });

    // Act
    const started = await manager.start(`${JSON.stringify(process.execPath)} -e "1"`, dir);
    manager.trackForeground(5555, "vitest run");

    // Assert
    expect(registry.pids()).toEqual(expect.arrayContaining([started.pid, 5555]));
    const deadline = Date.now() + 10_000;
    while (registry.pids().includes(started.pid) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(registry.pids()).toEqual([5555]);
    manager.untrackForeground(5555);
    expect(registry.pids()).toEqual([]);
  });

  it("shutdownAll stops foreground commands too and clears the registry", () => {
    const registry = new ProcessRegistry({ dir, hostPid: 100, readSignatures: table({}) });
    const killProcessTree = vi.fn();
    const manager = new ProcessManager({ bgDir: dir, registry, killProcessTree });
    manager.trackForeground(5555);

    manager.shutdownAll();

    expect(killProcessTree).toHaveBeenCalledWith(5555);
    expect(registry.pids()).toEqual([]);
    expect(manager.allPids()).toEqual([]);
  });
});

describe("sweepOrphanedProcesses", () => {
  const quiet = (): void => {};

  it("kills matching groups of a dead host, then SIGKILLs survivors after the grace", async () => {
    // Arrange: host 100 is gone; 200 and 300 still run with their recorded starts.
    const file = writeHostFile(100, [
      { pid: 200, command: "npm run dev", signature: "sig-200" },
      { pid: 300, command: "chrome", signature: "sig-300" },
    ]);
    const kill = vi.fn(() => true) as unknown as typeof process.kill;
    const sleep = vi.fn(async () => {});

    // Act
    const result = await sweepOrphanedProcesses({
      dir,
      platform: "darwin",
      selfPid: 1,
      readSignatures: table({ 200: "sig-200", 300: "sig-300" }),
      kill,
      sleep,
      log: quiet,
    });

    // Assert
    expect(result.killed.map((p) => p.pid)).toEqual([200, 300]);
    expect(kill).toHaveBeenCalledWith(-200, "SIGTERM");
    expect(kill).toHaveBeenCalledWith(-300, "SIGTERM");
    expect(sleep).toHaveBeenCalledWith(3_000);
    expect(kill).toHaveBeenCalledWith(-200, "SIGKILL");
    expect(kill).toHaveBeenCalledWith(-300, "SIGKILL");
    expect(fs.existsSync(file)).toBe(false);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("skips a pid whose start signature changed (PID reuse) and one never verified", async () => {
    writeHostFile(100, [
      { pid: 200, command: "npm run dev", signature: "sig-200" },
      { pid: 400, command: "python x.py", signature: null },
    ]);
    const kill = vi.fn(() => true) as unknown as typeof process.kill;

    const result = await sweepOrphanedProcesses({
      dir,
      platform: "linux",
      selfPid: 1,
      readSignatures: table({ 200: "someone-else", 400: "sig-400" }),
      kill,
      sleep: async () => {},
      log: quiet,
    });

    expect(kill).not.toHaveBeenCalled();
    expect(result.skipped.map((p) => p.pid)).toEqual([200, 400]);
    expect(result.removedFiles).toHaveLength(1);
  });

  it("leaves a live host's file and processes alone", async () => {
    const file = writeHostFile(100, [{ pid: 200, command: "npm run dev", signature: "sig-200" }]);
    const kill = vi.fn(() => true) as unknown as typeof process.kill;

    const result = await sweepOrphanedProcesses({
      dir,
      platform: "darwin",
      selfPid: 1,
      readSignatures: table({ 100: "host-start", 200: "sig-200" }),
      kill,
      log: quiet,
    });

    expect(kill).not.toHaveBeenCalled();
    expect(result.removedFiles).toEqual([]);
    expect(fs.existsSync(file)).toBe(true);
  });

  it("treats a host pid reused by another process as dead", async () => {
    writeHostFile(100, [{ pid: 200, command: "vite", signature: "sig-200" }]);
    const kill = vi.fn(() => true) as unknown as typeof process.kill;

    const result = await sweepOrphanedProcesses({
      dir,
      platform: "darwin",
      selfPid: 1,
      readSignatures: table({ 100: "a-different-process", 200: "sig-200" }),
      kill,
      sleep: async () => {},
      log: quiet,
    });

    expect(result.killed.map((p) => p.pid)).toEqual([200]);
  });

  it("does not SIGKILL a group whose leader exited during the grace period", async () => {
    writeHostFile(100, [{ pid: 200, command: "vite", signature: "sig-200" }]);
    let exited = false;
    const kill = vi.fn(() => true) as unknown as typeof process.kill;
    const readSignatures: ReadSignatures = async (pids) =>
      table(exited ? {} : { 200: "sig-200" })(pids);

    await sweepOrphanedProcesses({
      dir,
      platform: "darwin",
      selfPid: 1,
      readSignatures,
      kill,
      sleep: async () => {
        exited = true;
      },
      log: quiet,
    });

    expect(kill).toHaveBeenCalledWith(-200, "SIGTERM");
    expect(kill).not.toHaveBeenCalledWith(-200, "SIGKILL");
  });

  it("never sweeps its own file, and does nothing when ps cannot be read", async () => {
    writeHostFile(1, [{ pid: 200, command: "vite", signature: "sig-200" }]);
    writeHostFile(100, [{ pid: 300, command: "vite", signature: "sig-300" }]);
    const kill = vi.fn(() => true) as unknown as typeof process.kill;

    const result = await sweepOrphanedProcesses({
      dir,
      platform: "darwin",
      selfPid: 1,
      readSignatures: async () => null,
      kill,
      log: quiet,
    });

    expect(kill).not.toHaveBeenCalled();
    expect(result.skippedReason).toBe("process table unreadable");
    expect(fs.readdirSync(dir).sort()).toEqual(["1.json", "100.json"]);
  });

  it("skips Windows entirely, logging why", async () => {
    writeHostFile(100, [{ pid: 200, command: "vite", signature: "sig-200" }]);
    const log = vi.fn();

    const result = await sweepOrphanedProcesses({ dir, platform: "win32", log });

    expect(result.skippedReason).toBe("windows");
    expect(log).toHaveBeenCalledWith("INFO", expect.stringContaining("Windows"));
    expect(fs.existsSync(path.join(dir, "100.json"))).toBe(true);
  });
});

describe("signature parsing", () => {
  it("reads ps lstart rows", () => {
    const out = parsePsLstart("  200 Mon Nov 30 10:00:01 2026\n 3001 Tue Dec  1 09:05:00 2026\n");
    expect(out.get(200)).toBe("lstart:Mon Nov 30 10:00:01 2026");
    expect(out.get(3001)).toBe("lstart:Tue Dec 1 09:05:00 2026");
  });

  it("reads starttime from /proc/<pid>/stat even when comm has spaces and parens", () => {
    const fields = Array.from({ length: 30 }, (_, i) => String(i + 3));
    const stat = `123 (my (odd) proc) S ${fields.slice(1).join(" ")}`;
    // Field 22 overall is index 19 after the state field.
    expect(parseProcStatStartTime(stat)).toBe(String(22));
  });
});
