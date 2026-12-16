import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getAppPaths } from "@prestyj/engine/internal/config.js";
import { playRoot } from "@prestyj/engine/internal/core/play-store.js";
import type { PlayServiceHealth, PlayServiceInfo } from "@prestyj/protocol";
import { playLeaseFile, readPlayLease } from "@prestyj/engine/internal/core/play-ledger-lease.js";
import { installLoginItem, uninstallLoginItem, type LoginItemOptions } from "./login-item.js";
import { PLAY_SERVICE_ENV, playServiceFile, readPlayServiceInfo } from "./runtime.js";

/**
 * `ezcoder play-service start [--detach] | status | stop [--force]`: the
 * persistent Play service is the app sidecar run with `EZ_PLAY_SERVICE=1`
 * (no parent-death exit, single instance by the Play lease, `service.json`).
 * Everything lives under `~/.ezcoder/play` of the current HOME, so an
 * isolated HOME is an isolated service.
 */

export const PLAY_SERVICE_HELP = `EZ Coder Play service — the persistent executor Pew and the desktop app talk to.

  ezcoder play-service start [--detach]   run it (foreground, or detached and wait until healthy)
  ezcoder play-service status             JSON: running, pid, port, version, runningJobs
  ezcoder play-service stop [--force]     stop it; refuses while jobs run unless --force
  ezcoder play-service install            start it at login (macOS LaunchAgent, systemd user unit, Windows logon task)
  ezcoder play-service uninstall          remove the login item (a running service keeps running)

State: ~/.ezcoder/play (service.json, ledger/, service.log). See docs/play-service.md.`;

export interface PlayServiceStatus {
  running: boolean;
  healthy: boolean;
  pid: number | null;
  port: number | null;
  version: string | null;
  startedAt: string | null;
  runningJobs: number | null;
  leaseHolder: boolean | null;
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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function probePlayService(
  info: PlayServiceInfo,
  timeoutMs = 2000,
): Promise<PlayServiceHealth | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${info.port}/play/v1/health`, {
      headers: { "x-ez-token": info.token },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const health = (await res.json()) as PlayServiceHealth;
    return health.pid === undefined || health.pid === info.pid ? health : null;
  } catch {
    return null;
  }
}

export async function playServiceStatus(playDir: string): Promise<PlayServiceStatus> {
  const info = readPlayServiceInfo(playDir);
  const none: PlayServiceStatus = {
    running: false,
    healthy: false,
    pid: null,
    port: null,
    version: null,
    startedAt: null,
    runningJobs: null,
    leaseHolder: null,
  };
  if (!info || !pidAlive(info.pid)) return none;
  const health = await probePlayService(info);
  return {
    running: true,
    healthy: !!health,
    pid: info.pid,
    port: info.port,
    version: health?.version ?? info.version,
    startedAt: info.startedAt,
    runningJobs: health?.runningJobs ?? null,
    leaseHolder: health?.leaseHolder ?? null,
  };
}

export interface StartOptions {
  playDir: string;
  /** argv (after the node binary) that runs the service in the foreground. */
  entry: string[];
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  timeoutMs?: number;
}

export type StartResult =
  | { ok: true; started: boolean; status: PlayServiceStatus }
  | { ok: false; error: string; logTail?: string };

function logTail(file: string): string {
  try {
    return fs.readFileSync(file, "utf8").slice(-2000);
  } catch {
    return "";
  }
}

/** Start the service detached (own session, stdio to service.log) and wait until it's healthy. */
export async function startPlayServiceDetached(opts: StartOptions): Promise<StartResult> {
  const existing = await playServiceStatus(opts.playDir);
  if (existing.running && existing.healthy) return { ok: true, started: false, status: existing };
  const stale = readPlayServiceInfo(opts.playDir);
  if (stale && !pidAlive(stale.pid)) fs.rmSync(playServiceFile(opts.playDir), { force: true });

  fs.mkdirSync(opts.playDir, { recursive: true, mode: 0o700 });
  const logFile = path.join(opts.playDir, "service.log");
  const fd = fs.openSync(logFile, "a", 0o600);
  let child;
  try {
    child = spawn(process.execPath, opts.entry, {
      detached: true,
      stdio: ["ignore", fd, fd],
      cwd: opts.cwd ?? os.homedir(),
      env: { ...(opts.env ?? process.env), [PLAY_SERVICE_ENV]: "1", GG_APP_PORT: "0" },
      windowsHide: true,
    });
  } finally {
    fs.closeSync(fd);
  }
  let exited: number | null | undefined;
  child.on("exit", (code) => {
    exited = code;
  });
  child.on("error", () => {
    exited = -1;
  });
  child.unref();

  const deadline = Date.now() + (opts.timeoutMs ?? 60_000);
  while (Date.now() < deadline) {
    const info = readPlayServiceInfo(opts.playDir);
    if (info && pidAlive(info.pid)) {
      const status = await playServiceStatus(opts.playDir);
      if (status.healthy) return { ok: true, started: info.pid === child.pid, status };
    }
    // Exit 3: another service won the lease meanwhile; keep waiting for its health.
    if (exited !== undefined && exited !== 3) {
      return {
        ok: false,
        error: `the Play service exited (${String(exited)})`,
        logTail: logTail(logFile),
      };
    }
    await sleep(150);
  }
  return {
    ok: false,
    error: "the Play service didn't become healthy in time",
    logTail: logTail(logFile),
  };
}

export type StopResult =
  | { ok: true; stopped: boolean; reason?: "not_running"; pid?: number }
  | { ok: false; error: "jobs_running" | "still_running"; runningJobs?: number; pid?: number };

export async function stopPlayService(
  playDir: string,
  opts: { force?: boolean; timeoutMs?: number } = {},
): Promise<StopResult> {
  const status = await playServiceStatus(playDir);
  if (!status.running || status.pid === null) {
    if (readPlayServiceInfo(playDir)) fs.rmSync(playServiceFile(playDir), { force: true });
    return { ok: true, stopped: false, reason: "not_running" };
  }
  const pid = status.pid;
  if (!opts.force && (status.runningJobs ?? 0) > 0) {
    return { ok: false, error: "jobs_running", runningJobs: status.runningJobs ?? 0, pid };
  }
  // Graceful teardown (live jobs → interrupted, ledger compacted, lease
  // released): ask the service over HTTP (works on every OS; Windows has no
  // SIGTERM), else SIGTERM.
  const info = readPlayServiceInfo(playDir);
  const asked = info ? await requestShutdown(info, opts.force === true) : false;
  if (!asked) {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // Already gone.
    }
  }
  const deadline = Date.now() + (opts.timeoutMs ?? 20_000);
  while (pidAlive(pid) && Date.now() < deadline) await sleep(100);
  if (pidAlive(pid)) {
    if (!opts.force) return { ok: false, error: "still_running", pid };
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Gone meanwhile.
    }
    const hard = Date.now() + 5000;
    while (pidAlive(pid) && Date.now() < hard) await sleep(100);
  }
  if (readPlayServiceInfo(playDir)?.pid === pid)
    fs.rmSync(playServiceFile(playDir), { force: true });
  // A hard kill leaves the dead process's lease behind; it's stale either way.
  const lockFile = playLeaseFile(playDir);
  if (readPlayLease(lockFile)?.pid === pid && !pidAlive(pid)) fs.rmSync(lockFile, { force: true });
  return { ok: true, stopped: true, pid };
}

/** `POST /play/v1/shutdown`; true when the service accepted. */
async function requestShutdown(info: PlayServiceInfo, force: boolean): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${info.port}/play/v1/shutdown`, {
      method: "POST",
      headers: { "x-ez-token": info.token, "content-type": "application/json" },
      body: JSON.stringify({ force }),
      signal: AbortSignal.timeout(3000),
    });
    return res.status === 202;
  } catch {
    return false;
  }
}

function print(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

/** `ezcoder play-service …` (argv after the command). Resolves the exit code; undefined = keep running. */
export async function runPlayServiceCommand(args: string[]): Promise<number | undefined> {
  const [command, ...rest] = args;
  const playDir = playRoot(getAppPaths().agentDir);
  const flag = (name: string) => rest.includes(name);
  const unknown = rest.find((a) => !["--detach", "--force"].includes(a));
  if (!command || ["help", "-h", "--help"].includes(command) || unknown) {
    process.stdout.write(`${PLAY_SERVICE_HELP}\n`);
    return command && !["help", "-h", "--help"].includes(command) ? 2 : 0;
  }
  if (command === "status") {
    print(await playServiceStatus(playDir));
    return 0;
  }
  if (command === "stop") {
    const out = await stopPlayService(playDir, { force: flag("--force") });
    print(out);
    if (!out.ok && out.error === "jobs_running") {
      process.stderr.write(
        `${out.runningJobs} job(s) running; use --force to interrupt them and stop.\n`,
      );
    }
    return out.ok ? 0 : 1;
  }
  if (command === "install" || command === "uninstall") {
    const script = process.argv[1];
    if (!script) throw new Error("can't find the ezcoder entry script");
    const platform = process.platform;
    if (platform !== "darwin" && platform !== "linux" && platform !== "win32") {
      print({ ok: false, error: `login items aren't supported on ${platform}` });
      return 1;
    }
    const opts: LoginItemOptions = {
      platform,
      home: os.homedir(),
      playDir,
      command: [process.execPath, ...process.execArgv, path.resolve(script)],
    };
    const out = command === "install" ? installLoginItem(opts) : uninstallLoginItem(opts);
    print(out);
    return out.ok ? 0 : 1;
  }
  if (command === "start") {
    const existing = await playServiceStatus(playDir);
    if (existing.running && existing.healthy) {
      print({ ok: true, started: false, status: existing });
      return 0;
    }
    if (flag("--detach")) {
      const script = process.argv[1];
      if (!script) throw new Error("can't find the ezcoder entry script");
      const out = await startPlayServiceDetached({
        playDir,
        entry: [...process.execArgv, script, "play-service", "start"],
      });
      print(out);
      return out.ok ? 0 : 1;
    }
    // Foreground: this process becomes the service.
    process.env[PLAY_SERVICE_ENV] = "1";
    process.env.GG_APP_PORT ??= "0";
    await import("../app-sidecar.js");
    return undefined;
  }
  process.stdout.write(`${PLAY_SERVICE_HELP}\n`);
  return 2;
}
