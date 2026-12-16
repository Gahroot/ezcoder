/**
 * Orphan registry for agent-started commands.
 *
 * Agent commands run detached (each is its own process-group leader), so when
 * their host — the desktop app daemon or a CLI process — crashes or is
 * force-quit, nothing kills them: dev servers, test runners and headless
 * browsers pile up across sessions until the machine runs out of memory.
 *
 * Every host keeps one small file, `~/.ezcoder/processes/<hostPid>.json`,
 * listing the live process groups it owns together with a start-time
 * signature. A normal exit empties it. On startup, each host sweeps files whose
 * host is gone and stops every listed group whose leader still carries the
 * recorded signature — a PID the OS has since handed to an unrelated process
 * never matches, so it is never signalled.
 *
 * Windows is skipped: there are no process groups, and the shell pids we see
 * (msys) do not map safely onto the native process table, so identity cannot
 * be verified.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export interface RegistryEntry {
  pid: number;
  command: string;
  /** Start-time signature of the group leader; null when it could not be read. */
  signature: string | null;
}

interface RegistryFile {
  hostPid: number;
  hostSignature: string | null;
  entries: RegistryEntry[];
}

/**
 * Start-time signature for each pid that is alive. Pids missing from the map
 * are not running. Resolves to null when the process table could not be read
 * at all, so callers never mistake "unknown" for "dead".
 */
export type ReadSignatures = (pids: number[]) => Promise<Map<number, string> | null>;

/** Longest command text kept per entry; enough to recognise it in a log. */
const COMMAND_CHARS = 200;
/** Grace between SIGTERM and SIGKILL for swept groups. */
export const SWEEP_KILL_GRACE_MS = 3_000;

export function defaultProcessRegistryDir(): string {
  return path.join(os.homedir(), ".ezcoder", "processes");
}

/** Pull the `starttime` field (22nd) out of a `/proc/<pid>/stat` line. */
export function parseProcStatStartTime(stat: string): string | undefined {
  // `pid (comm) state …` — comm may hold spaces and parens, so split after the LAST `)`.
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  const start = fields[19];
  return start && /^\d+$/.test(start) ? start : undefined;
}

/** Parse `ps -o pid=,lstart=` rows into pid → signature. */
export function parsePsLstart(stdout: string): Map<number, string> {
  const out = new Map<number, string>();
  for (const line of stdout.split("\n")) {
    const match = /^\s*(\d+)\s+(\S.*\S)\s*$/.exec(line);
    if (!match) continue;
    out.set(Number(match[1]), `lstart:${match[2]!.replace(/\s+/g, " ")}`);
  }
  return out;
}

/**
 * Default signature reader: `/proc/<pid>/stat` on Linux, one batched
 * `ps -o pid=,lstart= -p a,b,c` elsewhere. POSIX only.
 */
export const readProcessSignatures: ReadSignatures = async (pids) => {
  const unique = [...new Set(pids.filter((pid) => Number.isInteger(pid) && pid > 0))];
  const out = new Map<number, string>();
  if (unique.length === 0) return out;
  if (process.platform === "linux" && fs.existsSync("/proc/self/stat")) {
    await Promise.all(
      unique.map(async (pid) => {
        try {
          const start = parseProcStatStartTime(await fsp.readFile(`/proc/${pid}/stat`, "utf-8"));
          if (start) out.set(pid, `proc:${start}`);
        } catch {
          // Not running.
        }
      }),
    );
    return out;
  }
  // Absolute path when present: a bare `ps` resolves through a PATH we do not control.
  const ps = fs.existsSync("/bin/ps") ? "/bin/ps" : "ps";
  return new Promise((resolve) => {
    execFile(
      ps,
      ["-o", "pid=,lstart=", "-p", unique.join(",")],
      { encoding: "utf-8", timeout: 5_000, env: { ...process.env, LC_ALL: "C" } },
      (error, stdout, stderr) => {
        // ps exits 1 silently when none of the pids exist; that is an answer.
        // Exit 1 WITH a message (e.g. "process id too large") prints nothing
        // for the valid pids either, so it must not read as "all dead".
        const code = (error as (Error & { code?: unknown }) | null)?.code;
        if (error && (code !== 1 || String(stderr ?? "").trim() !== "")) {
          resolve(null);
          return;
        }
        resolve(parsePsLstart(typeof stdout === "string" ? stdout : ""));
      },
    );
  });
};

export interface ProcessRegistryOptions {
  /** Directory holding one `<hostPid>.json` per host. */
  dir: string;
  hostPid?: number;
  readSignatures?: ReadSignatures;
}

/**
 * This host's registry file. Shared by every ProcessManager in the process (a
 * daemon runs many sessions), keyed by leader pid. Writes are synchronous and
 * atomic (tmp + rename) so the file is current even if the host dies next.
 */
export class ProcessRegistry {
  readonly dir: string;
  readonly hostPid: number;
  private readonly readSignatures: ReadSignatures;
  private readonly entries = new Map<number, RegistryEntry>();
  private hostSignature: string | null = null;
  private hostSignatureRequested = false;

  constructor(options: ProcessRegistryOptions) {
    this.dir = options.dir;
    this.hostPid = options.hostPid ?? process.pid;
    this.readSignatures = options.readSignatures ?? readProcessSignatures;
  }

  get file(): string {
    return path.join(this.dir, `${this.hostPid}.json`);
  }

  /** Record a live process group this host owns. Never throws. */
  add(pid: number, command: string): void {
    if (!Number.isInteger(pid) || pid <= 0) return;
    const entry: RegistryEntry = { pid, command: command.slice(0, COMMAND_CHARS), signature: null };
    this.entries.set(pid, entry);
    this.write();
    const wanted = this.hostSignatureRequested ? [pid] : [pid, this.hostPid];
    this.hostSignatureRequested = true;
    void this.readSignatures(wanted)
      .then((sigs) => {
        if (!sigs) return;
        if (this.hostSignature === null) this.hostSignature = sigs.get(this.hostPid) ?? null;
        // The process may have exited (or been replaced) while ps ran.
        if (this.entries.get(pid) !== entry) return;
        entry.signature = sigs.get(pid) ?? null;
        this.write();
      })
      .catch(() => {});
  }

  /** The process exited or was stopped. Never throws. */
  remove(pid: number | undefined): void {
    if (!pid || !this.entries.delete(pid)) return;
    this.write();
  }

  /** Pids currently recorded. Exposed for tests. */
  pids(): number[] {
    return [...this.entries.keys()];
  }

  private write(): void {
    try {
      if (this.entries.size === 0) {
        fs.rmSync(this.file, { force: true });
        return;
      }
      fs.mkdirSync(this.dir, { recursive: true });
      const body: RegistryFile = {
        hostPid: this.hostPid,
        hostSignature: this.hostSignature,
        entries: [...this.entries.values()],
      };
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(body));
      fs.renameSync(tmp, this.file);
    } catch {
      // Best effort: a missing registry only weakens crash cleanup.
    }
  }
}

let sharedRegistry: ProcessRegistry | null | undefined;

/**
 * The host-wide registry used by ProcessManagers that were not given one.
 * Null on Windows (identity cannot be verified, so nothing would be swept) and
 * under vitest, which must never write to the real home directory.
 */
export function defaultProcessRegistry(): ProcessRegistry | null {
  if (sharedRegistry === undefined) {
    sharedRegistry =
      process.platform === "win32" || process.env.VITEST
        ? null
        : new ProcessRegistry({ dir: defaultProcessRegistryDir() });
  }
  return sharedRegistry;
}

export interface SweepOptions {
  dir?: string;
  platform?: NodeJS.Platform;
  /** This process; its own file is never swept. */
  selfPid?: number;
  readSignatures?: ReadSignatures;
  kill?: typeof process.kill;
  sleep?: (ms: number) => Promise<void>;
  graceMs?: number;
  log?: (level: "INFO" | "WARN", message: string, fields?: Record<string, string>) => void;
}

export interface SweptProcess {
  hostPid: number;
  pid: number;
  command: string;
}

export interface SweepResult {
  /** Process groups that were signalled. */
  killed: SweptProcess[];
  /** Still-running pids left alone because their identity did not match. */
  skipped: SweptProcess[];
  /** Registry files removed (their host was gone). */
  removedFiles: string[];
  /** Why the sweep did nothing, if it did nothing on purpose. */
  skippedReason?: string;
}

function signalGroup(kill: typeof process.kill, pid: number, signal: NodeJS.Signals): void {
  try {
    kill(-pid, signal);
  } catch {
    try {
      kill(pid, signal);
    } catch {
      // Already gone.
    }
  }
}

function parseRegistryFile(raw: string): RegistryFile | null {
  try {
    const data = JSON.parse(raw) as Partial<RegistryFile>;
    if (!data || typeof data.hostPid !== "number" || !Array.isArray(data.entries)) return null;
    const entries = data.entries.filter(
      (e): e is RegistryEntry =>
        !!e && typeof e.pid === "number" && Number.isInteger(e.pid) && e.pid > 0,
    );
    return {
      hostPid: data.hostPid,
      hostSignature: typeof data.hostSignature === "string" ? data.hostSignature : null,
      entries,
    };
  } catch {
    return null;
  }
}

/**
 * Stop processes left behind by hosts that died without cleaning up.
 *
 * For each registry file whose host is no longer running (or whose pid now
 * belongs to a different process), SIGTERM every recorded process group whose
 * leader still has the recorded start-time signature, SIGKILL any that survive
 * the grace period, and delete the file. Entries without a signature, or whose
 * pid now carries a different one, are left alone. Never throws.
 */
export async function sweepOrphanedProcesses(options: SweepOptions = {}): Promise<SweepResult> {
  const result: SweepResult = { killed: [], skipped: [], removedFiles: [] };
  const report: NonNullable<SweepOptions["log"]> =
    options.log ??
    (await import("./logger.js").then(
      ({ log }) =>
        (level, message, fields) =>
          log(level, "processes", message, fields),
    ));
  const platform = options.platform ?? process.platform;
  if (platform === "win32") {
    result.skippedReason = "windows";
    report("INFO", "Orphan process sweep skipped on Windows (process identity not verifiable)");
    return result;
  }
  const dir = options.dir ?? defaultProcessRegistryDir();
  const selfPid = options.selfPid ?? process.pid;
  const readSignatures = options.readSignatures ?? readProcessSignatures;
  const kill = options.kill ?? process.kill.bind(process);
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  try {
    let names: string[];
    try {
      names = await fsp.readdir(dir);
    } catch {
      return result; // No registry yet.
    }
    const files: Array<{ file: string; data: RegistryFile | null; hostPid: number }> = [];
    for (const name of names) {
      const match = /^(\d+)\.json$/.exec(name);
      if (!match || Number(match[1]) === selfPid) continue;
      const file = path.join(dir, name);
      let raw = "";
      try {
        raw = await fsp.readFile(file, "utf-8");
      } catch {
        continue;
      }
      files.push({ file, data: parseRegistryFile(raw), hostPid: Number(match[1]) });
    }
    if (files.length === 0) return result;

    const allPids = files.flatMap((f) => [f.hostPid, ...(f.data?.entries.map((e) => e.pid) ?? [])]);
    const sigs = await readSignatures(allPids);
    if (!sigs) {
      result.skippedReason = "process table unreadable";
      report("WARN", "Orphan process sweep skipped: could not read the process table");
      return result;
    }

    const pending: SweptProcess[] = [];
    const pendingSigs = new Map<number, string>();
    for (const { file, data, hostPid } of files) {
      const hostSig = sigs.get(hostPid);
      const recordedHostSig = data?.hostSignature ?? null;
      const hostAlive =
        hostSig !== undefined && (recordedHostSig === null || recordedHostSig === hostSig);
      if (hostAlive) continue;

      // Claim the file before acting so two hosts starting together never
      // sweep the same entries twice.
      const claimed = `${file}.sweep-${selfPid}`;
      try {
        await fsp.rename(file, claimed);
      } catch {
        continue;
      }
      for (const entry of data?.entries ?? []) {
        const record: SweptProcess = { hostPid, pid: entry.pid, command: entry.command ?? "" };
        const current = sigs.get(entry.pid);
        if (current === undefined) continue; // Already gone.
        if (!entry.signature || entry.signature !== current) {
          result.skipped.push(record);
          continue;
        }
        signalGroup(kill, entry.pid, "SIGTERM");
        pending.push(record);
        pendingSigs.set(entry.pid, current);
      }
      await fsp.rm(claimed, { force: true }).catch(() => {});
      result.removedFiles.push(file);
    }

    if (pending.length > 0) {
      await sleep(options.graceMs ?? SWEEP_KILL_GRACE_MS);
      const after = await readSignatures(pending.map((p) => p.pid));
      for (const proc of pending) {
        // Only SIGKILL a leader that is still the very process we signalled.
        if (after && after.get(proc.pid) === pendingSigs.get(proc.pid)) {
          signalGroup(kill, proc.pid, "SIGKILL");
        }
      }
    }
    result.killed = pending;

    for (const proc of pending) {
      report("INFO", "Stopped orphaned agent process", {
        pid: String(proc.pid),
        hostPid: String(proc.hostPid),
        command: proc.command,
      });
    }
    for (const proc of result.skipped) {
      report("INFO", "Left running process alone: identity does not match registry", {
        pid: String(proc.pid),
        hostPid: String(proc.hostPid),
      });
    }
    if (result.removedFiles.length > 0) {
      report("INFO", "Orphan process sweep finished", {
        killed: String(pending.length),
        skipped: String(result.skipped.length),
        files: String(result.removedFiles.length),
      });
    }
  } catch (error) {
    report("WARN", "Orphan process sweep failed", {
      message: error instanceof Error ? error.message : String(error),
    });
  }
  return result;
}
