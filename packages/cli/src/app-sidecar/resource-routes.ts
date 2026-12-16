// GET /resources: memory per window session, for the desktop app's header chip.
// Daemon-level (it lists every session); the caller's own session is marked
// via the x-ez-session header. One process-table read serves every window.
import type http from "node:http";
import os from "node:os";
import path from "node:path";
import { availableMemoryBytes } from "@prestyj/engine/internal/core/fleet/node/info.js";
import { log } from "@prestyj/engine/internal/core/logger.js";
import {
  PROCESS_TABLE_TTL_MS,
  ProcessTableCache,
  measureProcessTrees,
  type ProcessRow,
} from "@prestyj/engine/internal/core/session-resources.js";
import { daemonJson } from "./http.js";
import type { SessionContext } from "./session-types.js";

const GB = 1024 ** 3;
/** Under this share of free memory the machine counts as low. */
export const LOW_MEMORY_FRACTION = 0.15;
const TOP_PROCESSES = 3;

export interface ResourceProcess {
  name: string;
  memoryGb: number;
}

export interface ResourceSession {
  id: string;
  /** Folder name of the session's project. */
  project: string;
  cwd: string;
  /** Null when the process table can't be read on this machine. */
  memoryGb: number | null;
  processCount: number;
  /** The window that asked. */
  current: boolean;
  /** Heaviest processes first, at most three. */
  top: ResourceProcess[];
}

export interface ResourcesPayload {
  /** False when per-process memory can't be read here (sessions then have null memory). */
  available: boolean;
  machine: { totalGb: number; availableGb: number; availablePercent: number; low: boolean };
  daemon: { pid: number; memoryGb: number };
  currentSessionId: string | null;
  /** Heaviest first. */
  sessions: ResourceSession[];
}

export type ResourceSessionSource = Pick<SessionContext, "id" | "cwd" | "session">;

export interface ResourceDeps {
  table: ProcessTableCache;
  totalMemory: () => number;
  availableMemory: () => number;
  daemonPid: number;
  daemonRss: () => number;
}

/** `availableMemoryBytes` runs vm_stat synchronously on macOS: read it at most every 5 s. */
function cachedAvailableMemory(): () => number {
  let last: { at: number; bytes: number } | null = null;
  return () => {
    const now = Date.now();
    if (!last || now - last.at >= PROCESS_TABLE_TTL_MS) {
      last = { at: now, bytes: availableMemoryBytes() };
    }
    return last.bytes;
  };
}

let shared: ResourceDeps | undefined;
/** The daemon's deps; the table cache is shared so every window hits one read. */
export function defaultResourceDeps(): ResourceDeps {
  shared ??= {
    table: new ProcessTableCache(),
    totalMemory: () => os.totalmem(),
    availableMemory: cachedAvailableMemory(),
    daemonPid: process.pid,
    daemonRss: () => process.memoryUsage.rss(),
  };
  return shared;
}

const gb = (bytes: number): number => Math.round((bytes / GB) * 1000) / 1000;

/** Build the payload from one process-table snapshot. */
export function buildResources(
  sessions: Iterable<ResourceSessionSource>,
  rows: readonly ProcessRow[] | "unavailable",
  currentSessionId: string | null,
  deps: Pick<ResourceDeps, "totalMemory" | "availableMemory" | "daemonPid" | "daemonRss">,
): ResourcesPayload {
  const total = deps.totalMemory();
  const free = Math.min(deps.availableMemory(), total);
  const table = rows === "unavailable" ? null : rows;
  const daemonRow = table?.find((r) => r.pid === deps.daemonPid);
  const list: ResourceSession[] = [];
  for (const s of sessions) {
    let pids: number[] = [];
    try {
      pids = s.session.resourceRootPids();
    } catch {
      // A session mid-dispose: count nothing for it.
    }
    const usage = table ? measureProcessTrees(table, pids) : null;
    list.push({
      id: s.id,
      project: path.basename(s.cwd) || s.cwd,
      cwd: s.cwd,
      memoryGb: usage ? gb(usage.rssBytes) : null,
      processCount: usage?.processes.length ?? 0,
      current: s.id === currentSessionId,
      top: (usage?.processes ?? [])
        .slice(0, TOP_PROCESSES)
        .map((p) => ({ name: p.name, memoryGb: gb(p.rssBytes) })),
    });
  }
  list.sort((a, b) => (b.memoryGb ?? 0) - (a.memoryGb ?? 0));
  return {
    available: table !== null,
    machine: {
      totalGb: gb(total),
      availableGb: gb(free),
      availablePercent: total > 0 ? Math.round((free / total) * 1000) / 10 : 0,
      low: total > 0 && free / total < LOW_MEMORY_FRACTION,
    },
    daemon: { pid: deps.daemonPid, memoryGb: gb(daemonRow?.rssBytes ?? deps.daemonRss()) },
    currentSessionId,
    sessions: list,
  };
}

export function handleResourceRoutes(
  sessions: ReadonlyMap<string, ResourceSessionSource>,
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: string,
  method: string,
  deps: ResourceDeps = defaultResourceDeps(),
): boolean {
  if (method !== "GET" || url !== "/resources") return false;
  const header = req.headers["x-ez-session"];
  const current = typeof header === "string" && header.length > 0 ? header : null;
  void deps.table
    .read()
    .then((rows) => {
      if (!res.destroyed)
        daemonJson(res, 200, buildResources(sessions.values(), rows, current, deps));
    })
    .catch((error: unknown) => {
      log("WARN", "app-sidecar", "resources read failed", { error: String(error) });
      if (!res.destroyed) daemonJson(res, 500, { error: "Memory use is unavailable right now." });
    });
  return true;
}
