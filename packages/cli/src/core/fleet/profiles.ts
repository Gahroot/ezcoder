// Learned workload profiles (~/.ezcoder/fleet/profiles.json). Every finished
// fleet job and fleet-placed validation stage records how long it ran and the
// most memory it used; the schedulers read them back to start the longest
// queued work first (shorter overall finish) and to send memory-hungry work
// to a machine with that much free. Plain JSON, last 10 runs per kind, no
// locks: two writers racing lose at most one sample.
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const PROFILES_FILE = "profiles.json";
const KEEP = 10;
const MAX_PROFILES = 500;

export interface WorkProfile {
  runs: number;
  /** Running time (not queue time) of the most recent runs, seconds. */
  seconds: number[];
  /** Peak memory of the most recent measured runs, GB. */
  memoryGb?: number[];
  /** Node of the last run. */
  node?: string;
  updatedAt: string;
}

export interface Expected {
  /** Median running time, seconds. */
  seconds: number;
  /** Highest recent peak memory, GB (undefined = never measured). */
  memoryGb?: number;
  runs: number;
}

interface ProfilesFile {
  version: 1;
  profiles: Record<string, WorkProfile>;
}

/** Profile key for a fleet job (config name) or an ad hoc command. */
export function jobProfileKey(projectKey: string, name: string, command: string, adhoc?: boolean) {
  return adhoc
    ? `${projectKey}|cmd:${createHash("sha1").update(command).digest("hex").slice(0, 12)}`
    : `${projectKey}|job:${name}`;
}

/** Profile key for a validation stage. */
export function stageProfileKey(project: string, stage: string): string {
  return `${project}|stage:${stage}`;
}

export class ProfileStore {
  private cache?: { at: number; data: ProfilesFile };
  constructor(
    private readonly dir: string,
    private readonly cacheMs = 5000,
  ) {}

  private get file(): string {
    return path.join(this.dir, PROFILES_FILE);
  }

  private read(): ProfilesFile {
    if (this.cache && Date.now() - this.cache.at < this.cacheMs) return this.cache.data;
    let data: ProfilesFile = { version: 1, profiles: {} };
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, "utf8")) as Partial<ProfilesFile>;
      if (raw && typeof raw.profiles === "object" && raw.profiles) {
        data = { version: 1, profiles: raw.profiles as Record<string, WorkProfile> };
      }
    } catch {
      // missing or damaged: start empty (it is only a cache of history)
    }
    this.cache = { at: Date.now(), data };
    return data;
  }

  all(): Record<string, WorkProfile> {
    return this.read().profiles;
  }

  /** Record one finished run. Ignores runs with no measurable time. */
  record(key: string, run: { seconds: number; memoryGb?: number; node?: string }): void {
    if (!Number.isFinite(run.seconds) || run.seconds < 0) return;
    this.cache = undefined;
    const data = this.read();
    const old = data.profiles[key];
    const p: WorkProfile = {
      runs: (old?.runs ?? 0) + 1,
      seconds: [...(old?.seconds ?? []), Math.round(run.seconds)].slice(-KEEP),
      ...(old?.memoryGb && { memoryGb: old.memoryGb }),
      ...((run.node ?? old?.node) && { node: run.node ?? old?.node }),
      updatedAt: new Date().toISOString(),
    };
    if (run.memoryGb !== undefined && run.memoryGb > 0) {
      p.memoryGb = [...(p.memoryGb ?? []), Math.round(run.memoryGb * 100) / 100].slice(-KEEP);
    }
    data.profiles[key] = p;
    const keys = Object.keys(data.profiles);
    if (keys.length > MAX_PROFILES) {
      keys
        .sort((a, b) => data.profiles[a]!.updatedAt.localeCompare(data.profiles[b]!.updatedAt))
        .slice(0, keys.length - MAX_PROFILES)
        .forEach((k) => delete data.profiles[k]);
    }
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const tmp = `${this.file}.${process.pid}.${randomBytes(3).toString("hex")}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n");
      fs.renameSync(tmp, this.file);
    } catch {
      // best effort
    }
    this.cache = { at: Date.now(), data };
  }

  expected(key: string): Expected | undefined {
    return expectedOf(this.read().profiles[key]);
  }
}

export function expectedOf(p: WorkProfile | undefined): Expected | undefined {
  if (!p?.seconds.length) return undefined;
  const s = [...p.seconds].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  const median = s.length % 2 ? s[mid]! : Math.round((s[mid - 1]! + s[mid]!) / 2);
  return {
    seconds: median,
    ...(p.memoryGb?.length && { memoryGb: Math.max(...p.memoryGb) }),
    runs: p.runs,
  };
}

/** Seconds between two ISO times (undefined when either is missing/invalid). */
export function runSeconds(startedAt?: string, finishedAt?: string): number | undefined {
  if (!startedAt || !finishedAt) return undefined;
  const s = (Date.parse(finishedAt) - Date.parse(startedAt)) / 1000;
  return Number.isFinite(s) && s >= 0 ? s : undefined;
}

/** Work with no history counts as this long when ordering a queue. */
export const UNKNOWN_SECONDS = 60;

/**
 * Longest expected work first (LPT: the shortest overall finish for a batch);
 * ties and unknowns keep their queue order. Pinned order is the caller's job.
 */
export function longestFirst<T>(
  items: readonly T[],
  seconds: (item: T) => number | undefined,
): T[] {
  return items
    .map((item, i) => ({ item, i, s: seconds(item) ?? UNKNOWN_SECONDS }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((x) => x.item);
}

/** "~3 min" / "~40 s" for status lines. */
export function formatExpected(seconds: number): string {
  if (seconds < 90) return `~${Math.max(1, Math.round(seconds))} s`;
  if (seconds < 5400) return `~${Math.round(seconds / 60)} min`;
  return `~${Math.round((seconds / 3600) * 10) / 10} h`;
}
