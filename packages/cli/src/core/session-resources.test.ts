import { describe, expect, it, vi } from "vitest";
import {
  ProcessTableCache,
  defaultProcessTableRunner,
  measureProcessTrees,
  parsePsOutput,
  parseWindowsProcessJson,
  shortCommandName,
  type ProcessRow,
} from "./session-resources.js";

const MB = 1024 * 1024;
const row = (pid: number, ppid: number, mb: number, command: string): ProcessRow => ({
  pid,
  ppid,
  rssBytes: mb * MB,
  command,
});

describe("parsePsOutput", () => {
  it("reads pid, ppid, rss (KiB) and a command with spaces", () => {
    const rows = parsePsOutput(
      "    1     0  2048 /sbin/launchd\n" +
        "  420   300 10240 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome Helper (Renderer)\n" +
        "garbage\n",
    );
    expect(rows).toEqual([
      { pid: 1, ppid: 0, rssBytes: 2 * MB, command: "/sbin/launchd" },
      {
        pid: 420,
        ppid: 300,
        rssBytes: 10 * MB,
        command: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome Helper (Renderer)",
      },
    ]);
  });
});

describe("shortCommandName", () => {
  it("keeps the basename and drops a Windows .exe", () => {
    expect(shortCommandName("/usr/local/bin/node")).toBe("node");
    expect(shortCommandName("C:\\Program Files\\nodejs\\node.exe")).toBe("node");
    expect(shortCommandName("vitest")).toBe("vitest");
  });
});

describe("measureProcessTrees", () => {
  const rows = [
    row(100, 1, 300, "/usr/bin/node"), // the daemon
    row(200, 100, 50, "/bin/zsh"), // a command (group leader)
    row(201, 200, 800, "/usr/local/bin/node"),
    row(202, 201, 1200, "esbuild"),
    row(300, 100, 400, "chrome-headless-shell"), // a browser
    row(301, 300, 90, "chrome-headless-shell"),
    row(500, 1, 999, "unrelated"),
  ];

  it("sums each root and all its descendants, heaviest first", () => {
    const usage = measureProcessTrees(rows, [200, 300]);
    expect(usage.rssBytes).toBe((50 + 800 + 1200 + 400 + 90) * MB);
    expect(usage.processes.map((p) => p.pid)).toEqual([202, 201, 300, 301, 200]);
    expect(usage.processes[0]).toEqual({ pid: 202, name: "esbuild", rssBytes: 1200 * MB });
  });

  it("counts a process once when two roots reach it, and skips gone roots", () => {
    const usage = measureProcessTrees(rows, [200, 201, 9999]);
    expect(usage.rssBytes).toBe((50 + 800 + 1200) * MB);
    expect(usage.processes).toHaveLength(3);
  });

  it("is empty without roots", () => {
    expect(measureProcessTrees(rows, [])).toEqual({ rssBytes: 0, processes: [] });
  });
});

describe("ProcessTableCache", () => {
  it("reuses one read for the TTL and shares a read in flight", async () => {
    let now = 0;
    const runner = vi.fn(async () => [row(1, 0, 1, "init")]);
    const cache = new ProcessTableCache(runner, 5_000, () => now);
    await Promise.all([cache.read(), cache.read()]);
    expect(runner).toHaveBeenCalledTimes(1);
    now = 4_999;
    await cache.read();
    expect(runner).toHaveBeenCalledTimes(1);
    now = 5_000;
    await cache.read();
    expect(runner).toHaveBeenCalledTimes(2);
  });

  it("turns a failing runner into 'unavailable'", async () => {
    const cache = new ProcessTableCache(async () => {
      throw new Error("boom");
    });
    expect(await cache.read()).toBe("unavailable");
  });
});

describe("Windows", () => {
  it("parses the CIM query's JSON, one object or many", () => {
    expect(
      parseWindowsProcessJson(
        '[{"ProcessId":4,"ParentProcessId":0,"WorkingSetSize":1048576,"Name":"System"},' +
          '{"ProcessId":10,"ParentProcessId":4,"WorkingSetSize":null,"Name":"node.exe"}]',
      ),
    ).toEqual([
      { pid: 4, ppid: 0, rssBytes: MB, command: "System" },
      { pid: 10, ppid: 4, rssBytes: 0, command: "node.exe" },
    ]);
    expect(
      parseWindowsProcessJson(
        '{"ProcessId":7,"ParentProcessId":1,"WorkingSetSize":2097152,"Name":"x.exe"}',
      ),
    ).toEqual([{ pid: 7, ppid: 1, rssBytes: 2 * MB, command: "x.exe" }]);
  });

  it("reports 'unavailable' when PowerShell can't be run", async () => {
    vi.resetModules();
    vi.doMock("node:child_process", () => ({
      execFile: (_f: string, _a: string[], _o: unknown, cb: (e: Error) => void) =>
        cb(new Error("powershell.exe not found")),
    }));
    const mod = await import("./session-resources.js");
    expect(await mod.defaultProcessTableRunner("win32")()).toBe("unavailable");
    vi.doUnmock("node:child_process");
  });
});

describe("defaultProcessTableRunner", () => {
  it.skipIf(process.platform === "win32")("reads this process from the real table", async () => {
    const rows = await defaultProcessTableRunner()();
    expect(rows).not.toBe("unavailable");
    expect((rows as ProcessRow[]).some((r) => r.pid === process.pid && r.rssBytes > 0)).toBe(true);
  });
});
