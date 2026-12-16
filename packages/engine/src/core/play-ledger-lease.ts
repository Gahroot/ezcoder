import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * The Play service's single-writer lease: `~/.ezcoder/play/engine.lock` holds
 * `{pid, startedAt}` of the process that owns the ledger. A lock is taken over
 * only when its pid is dead (or the pid was reused by a process that started
 * at a different time).
 */

export interface PlayLeaseInfo {
  pid: number;
  /** When the holding process started (ISO). */
  startedAt: string;
  hostname: string;
  acquiredAt: string;
  /** Random per acquisition: tells two leases of one process apart. */
  leaseId?: string;
}

export type PlayLease =
  | { held: true; file: string; info: PlayLeaseInfo; release: () => void; stillHeld: () => boolean }
  | { held: false; file: string; holder: PlayLeaseInfo | null };

export function playLeaseFile(playDir: string): string {
  return path.join(playDir, "engine.lock");
}

/** This process's start time, rounded to the second. */
export function processStartedAt(): string {
  const ms = Date.now() - process.uptime() * 1000;
  return new Date(Math.floor(ms / 1000) * 1000).toISOString();
}

export function readPlayLease(file: string): PlayLeaseInfo | null {
  try {
    const info = JSON.parse(fs.readFileSync(file, "utf8")) as PlayLeaseInfo;
    return typeof info.pid === "number" && typeof info.startedAt === "string" ? info : null;
  } catch {
    return null;
  }
}

function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** The pid's start time from `ps`, or null when it can't be read (Windows, no ps). */
function startTimeOf(pid: number): number | null {
  if (process.platform === "win32") return null;
  try {
    const out = execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], {
      encoding: "utf8",
      timeout: 2000,
      stdio: ["ignore", "pipe", "ignore"],
      env: { ...process.env, LC_ALL: "C", LANG: "C" },
    }).trim();
    const t = Date.parse(out);
    return Number.isFinite(t) ? t : null;
  } catch {
    return null;
  }
}

/** True when the process named in `info` is (as far as we can tell) still running. */
export function leaseHolderAlive(info: PlayLeaseInfo): boolean {
  if (info.hostname && info.hostname !== os.hostname()) return true;
  if (!pidAlive(info.pid)) return false;
  if (info.pid === process.pid) return info.startedAt === processStartedAt();
  const started = startTimeOf(info.pid);
  const claimed = Date.parse(info.startedAt);
  // A live pid whose start time differs by more than a few seconds is a reused pid.
  if (started !== null && Number.isFinite(claimed) && Math.abs(started - claimed) > 5000)
    return false;
  return true;
}

function tryCreate(file: string, info: PlayLeaseInfo): boolean {
  try {
    const fd = fs.openSync(file, "wx", 0o600);
    try {
      fs.writeSync(fd, `${JSON.stringify(info)}\n`);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw err;
  }
}

/**
 * Take the lease, or report who holds it. A dead holder's lock is removed
 * under a short-lived takeover lock so two contenders never remove each
 * other's fresh lock.
 */
export function acquirePlayLease(playDir: string, now = new Date()): PlayLease {
  fs.mkdirSync(playDir, { recursive: true, mode: 0o700 });
  const file = playLeaseFile(playDir);
  const info: PlayLeaseInfo = {
    pid: process.pid,
    startedAt: processStartedAt(),
    hostname: os.hostname(),
    acquiredAt: now.toISOString(),
    leaseId: crypto.randomBytes(8).toString("hex"),
  };
  const held = (): PlayLease => ({
    held: true,
    file,
    info,
    stillHeld: () => {
      const cur = readPlayLease(file);
      return !!cur && cur.pid === info.pid && cur.leaseId === info.leaseId;
    },
    release: () => {
      const cur = readPlayLease(file);
      if (cur && cur.pid === info.pid && cur.leaseId === info.leaseId)
        fs.rmSync(file, { force: true });
    },
  });
  for (let attempt = 0; attempt < 3; attempt++) {
    if (tryCreate(file, info)) return held();
    const holder = readPlayLease(file);
    if (holder && leaseHolderAlive(holder)) return { held: false, file, holder };
    // Dead (or unreadable) holder: take it over under the takeover lock.
    const takeover = `${file}.takeover`;
    const stat = fs.statSync(takeover, { throwIfNoEntry: false });
    if (stat && Date.now() - stat.mtimeMs > 30_000) fs.rmSync(takeover, { force: true });
    if (!tryCreate(takeover, info)) continue;
    try {
      const again = readPlayLease(file);
      const age = Date.now() - (fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0);
      const unreadable = holder === null && again === null && age > 2000;
      const sameDead =
        again !== null &&
        holder !== null &&
        again.pid === holder.pid &&
        again.acquiredAt === holder.acquiredAt &&
        again.leaseId === holder.leaseId;
      if (unreadable || sameDead || (again !== null && !leaseHolderAlive(again))) {
        fs.rmSync(file, { force: true });
      }
    } finally {
      fs.rmSync(takeover, { force: true });
    }
  }
  return { held: false, file, holder: readPlayLease(file) };
}
