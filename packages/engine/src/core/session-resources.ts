// Memory per session: the RSS of each session's process trees (agent commands,
// its browser, its sub-agent workers), read from ONE process-table snapshot.
// macOS charges every command an agent starts to the app, so this is how the
// desktop app shows which window is the heavy one.
import { execFile } from "node:child_process";

/** One row of the process table. */
export interface ProcessRow {
  pid: number;
  ppid: number;
  rssBytes: number;
  /** Executable path or name, as the OS reports it. */
  command: string;
}

/** Reads the whole process table, or "unavailable" when the OS can't be asked. */
export type ProcessTableRunner = () => Promise<ProcessRow[] | "unavailable">;

/** One process in a measured tree. */
export interface ProcessUsage {
  pid: number;
  /** Short command name (basename, no extension on Windows). */
  name: string;
  rssBytes: number;
}

export interface TreeUsage {
  rssBytes: number;
  /** Every process in the trees, heaviest first. */
  processes: ProcessUsage[];
}

/** Short display name: the basename of an executable path, minus a Windows `.exe`. */
export function shortCommandName(command: string): string {
  const trimmed = command.trim();
  const base = trimmed.split(/[\\/]/).filter(Boolean).pop() ?? trimmed;
  return base.replace(/\.exe$/i, "") || "?";
}

/** Parse `ps -axo pid=,ppid=,rss=,comm=` (rss in KiB; comm may contain spaces). */
export function parsePsOutput(out: string): ProcessRow[] {
  const rows: ProcessRow[] = [];
  for (const line of out.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (!m) continue;
    rows.push({
      pid: Number(m[1]),
      ppid: Number(m[2]),
      rssBytes: Number(m[3]) * 1024,
      command: (m[4] ?? "").trim(),
    });
  }
  return rows;
}

/** Parse `Get-CimInstance Win32_Process | … | ConvertTo-Json` output. */
export function parseWindowsProcessJson(out: string): ProcessRow[] {
  const parsed = JSON.parse(out.trim() || "[]") as unknown;
  const list = Array.isArray(parsed) ? parsed : [parsed];
  const rows: ProcessRow[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const pid = Number(r.ProcessId);
    const ppid = Number(r.ParentProcessId);
    const rss = Number(r.WorkingSetSize);
    if (!Number.isFinite(pid) || !Number.isFinite(ppid)) continue;
    rows.push({
      pid,
      ppid,
      rssBytes: Number.isFinite(rss) ? rss : 0,
      command: typeof r.Name === "string" ? r.Name : "",
    });
  }
  return rows;
}

const WINDOWS_SCRIPT =
  "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,WorkingSetSize,Name | ConvertTo-Json -Compress";

function run(file: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { encoding: "utf8", timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, windowsHide: true },
      (err, stdout) => (err ? reject(err) : resolve(stdout)),
    );
  });
}

/** The real process-table reader for `platform`: one `ps` or one CIM query. */
export function defaultProcessTableRunner(
  platform: NodeJS.Platform = process.platform,
): ProcessTableRunner {
  return async () => {
    try {
      if (platform === "win32") {
        const out = await run(
          "powershell.exe",
          ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_SCRIPT],
          15_000,
        );
        const rows = parseWindowsProcessJson(out);
        return rows.length > 0 ? rows : "unavailable";
      }
      const rows = parsePsOutput(await run("ps", ["-axo", "pid=,ppid=,rss=,comm="], 5_000));
      return rows.length > 0 ? rows : "unavailable";
    } catch {
      return "unavailable";
    }
  };
}

/**
 * Sum the trees rooted at `roots` (each root plus all its descendants). A
 * process reached from two roots counts once; roots no longer in the table
 * are skipped.
 */
export function measureProcessTrees(
  rows: readonly ProcessRow[],
  roots: readonly number[],
): TreeUsage {
  const byPid = new Map<number, ProcessRow>();
  const children = new Map<number, number[]>();
  for (const row of rows) {
    byPid.set(row.pid, row);
    const list = children.get(row.ppid);
    if (list) list.push(row.pid);
    else children.set(row.ppid, [row.pid]);
  }
  const seen = new Set<number>();
  const processes: ProcessUsage[] = [];
  const stack = roots.filter((pid) => byPid.has(pid));
  while (stack.length > 0) {
    const pid = stack.pop()!;
    if (seen.has(pid)) continue;
    seen.add(pid);
    const row = byPid.get(pid);
    if (!row) continue;
    processes.push({ pid, name: shortCommandName(row.command), rssBytes: row.rssBytes });
    // pid 0 parents everything on some systems; never walk from it.
    if (pid > 0) for (const child of children.get(pid) ?? []) stack.push(child);
  }
  processes.sort((a, b) => b.rssBytes - a.rssBytes);
  return { rssBytes: processes.reduce((sum, p) => sum + p.rssBytes, 0), processes };
}

/** How long one process-table read is reused. */
export const PROCESS_TABLE_TTL_MS = 5_000;

/**
 * The process table, read at most once per `ttlMs` however many windows ask;
 * concurrent callers share the one read in flight.
 */
export class ProcessTableCache {
  private cached: { at: number; rows: ProcessRow[] | "unavailable" } | null = null;
  private inFlight: Promise<ProcessRow[] | "unavailable"> | null = null;

  constructor(
    private readonly runner: ProcessTableRunner = defaultProcessTableRunner(),
    private readonly ttlMs = PROCESS_TABLE_TTL_MS,
    private readonly now: () => number = Date.now,
  ) {}

  async read(): Promise<ProcessRow[] | "unavailable"> {
    if (this.cached && this.now() - this.cached.at < this.ttlMs) return this.cached.rows;
    this.inFlight ??= this.runner()
      .catch((): "unavailable" => "unavailable")
      .then((rows) => {
        this.cached = { at: this.now(), rows };
        return rows;
      })
      .finally(() => {
        this.inFlight = null;
      });
    return this.inFlight;
  }
}
