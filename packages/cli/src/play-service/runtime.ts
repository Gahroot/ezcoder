import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import type { PlayChannel } from "@prestyj/protocol";
import { PlayLedger } from "@prestyj/engine/internal/core/play-ledger.js";
import {
  createLedgerApprovalBroker,
  type PlayLedgerBroker,
} from "@prestyj/engine/internal/core/play-ledger-broker.js";
import {
  acquirePlayLease,
  leaseHolderAlive,
  playLeaseFile,
  readPlayLease,
  type PlayLease,
} from "@prestyj/engine/internal/core/play-ledger-lease.js";
import { writeFileAtomicSync } from "@prestyj/engine/internal/core/play-ledger-grants.js";
import type { PlayServiceInfo } from "@prestyj/protocol";
import { CLI_VERSION } from "../cli/shared.js";
import { handlePlayServiceRoutes, type PlayServiceRoutesDeps } from "./routes.js";

/**
 * The Play service inside the app sidecar. The ledger (and so every
 * `/play/v1` route but health and pair) is open only in the process that
 * holds the Play lease, and only when it runs as the service
 * (`EZ_PLAY_SERVICE=1`, set by `ezcoder play-service start`). Anything else
 * answers `leaseHolder:false` / 503.
 */

export const PLAY_SERVICE_ENV = "EZ_PLAY_SERVICE";

/** `~/.ezcoder/play/service.json`: how Pew and the app reach the service (0600, has the token). */
export function playServiceFile(playDir: string): string {
  return path.join(playDir, "service.json");
}

export function readPlayServiceInfo(playDir: string): PlayServiceInfo | null {
  try {
    const info = JSON.parse(fs.readFileSync(playServiceFile(playDir), "utf8")) as PlayServiceInfo;
    return info.schemaVersion === 1 && typeof info.pid === "number" && typeof info.port === "number"
      ? info
      : null;
  } catch {
    return null;
  }
}

export interface PlayServiceRuntimeOptions {
  playDir: string;
  channels: () => Promise<PlayChannel[]>;
  messageCaptain: (channelId: string, text: string) => Promise<void>;
  log: (level: "INFO" | "WARN", message: string, data?: Record<string, unknown>) => void;
  /** Plain questions in Play channels and answering them (`/play/v1/requests`). */
  requests?: PlayServiceRoutesDeps["requests"];
  answerRequest?: PlayServiceRoutesDeps["answerRequest"];
  /** Graceful process shutdown (`POST /play/v1/shutdown`, service only). */
  shutdown?: () => void;
  env?: NodeJS.ProcessEnv;
}

export interface PlayServiceRuntime {
  /** Running as the persistent Play service (`EZ_PLAY_SERVICE=1`). */
  readonly persistent: boolean;
  readonly lease: PlayLease | null;
  readonly ledger: PlayLedger | null;
  /**
   * The durable approval broker (a `PlayApprovalBroker`): the scheduler passes
   * it to objective jobs' risky-step gates. Null unless this is the service.
   */
  readonly broker: PlayLedgerBroker | null;
  /** True when a persistent service couldn't take the lease (another one runs): exit. */
  readonly leaseConflict: boolean;
  /**
   * Whether this process should run Play's background loops (watchers,
   * scheduler): the service when it holds the lease; any other sidecar only
   * while no live service holds it.
   */
  runsPlayLoops: () => boolean;
  /** Listening: write service.json (service only). */
  announce: (port: number, token: string) => void;
  handle: (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: string,
    method: string,
  ) => boolean;
  close: () => void;
}

export function createPlayServiceRuntime(opts: PlayServiceRuntimeOptions): PlayServiceRuntime {
  const env = opts.env ?? process.env;
  const persistent = env[PLAY_SERVICE_ENV] === "1";
  let lease: PlayLease | null = null;
  let ledger: PlayLedger | null = null;
  let broker: PlayLedgerBroker | null = null;
  if (persistent) {
    try {
      lease = acquirePlayLease(opts.playDir);
      if (lease.held) {
        ledger = PlayLedger.open({ playDir: opts.playDir });
        const recovered = ledger.recover();
        if (recovered.jobs.length || recovered.objectives.length) {
          opts.log("WARN", "Play service restarted: work interrupted", recovered);
        }
        broker = createLedgerApprovalBroker(ledger, {
          log: (message, data) => opts.log("WARN", message, data),
        });
        opts.log("INFO", "Play service ledger open", { lastSeq: ledger.lastSeq });
      } else {
        opts.log("WARN", "Play lease held by another process", { holder: lease.holder });
      }
    } catch (error) {
      opts.log("WARN", "Play service ledger failed to open", { error: String(error) });
      if (lease?.held) lease.release();
      ledger = null;
      broker = null;
    }
  }
  const leaseConflict = persistent && !(lease?.held ?? false);
  let announced = false;
  const deps: PlayServiceRoutesDeps = {
    playDir: opts.playDir,
    version: CLI_VERSION,
    persistent,
    ledger: () => (lease?.held && lease.stillHeld() ? ledger : null),
    broker: () => broker,
    channels: opts.channels,
    messageCaptain: opts.messageCaptain,
    shutdown: persistent ? opts.shutdown : undefined,
    ...(opts.requests ? { requests: opts.requests } : {}),
    ...(opts.answerRequest ? { answerRequest: opts.answerRequest } : {}),
  };
  return {
    persistent,
    leaseConflict,
    runsPlayLoops: () => {
      if (persistent) return !!lease?.held && lease.stillHeld();
      const holder = readPlayLease(playLeaseFile(opts.playDir));
      return !holder || !leaseHolderAlive(holder);
    },
    announce(port, token) {
      if (!persistent || !lease?.held) return;
      const info: PlayServiceInfo & { persistent: true } = {
        schemaVersion: 1,
        pid: process.pid,
        port,
        token,
        version: CLI_VERSION,
        startedAt: new Date().toISOString(),
        persistent: true,
      };
      // Launched by the desktop app: its version (the app's compatibility check).
      const appVersion = env.EZ_PLAY_APP_VERSION;
      if (appVersion && /^[0-9A-Za-z.+-]{1,40}$/.test(appVersion)) info.appVersion = appVersion;
      writeFileAtomicSync(
        playServiceFile(opts.playDir),
        `${JSON.stringify(info, null, 2)}\n`,
        0o600,
      );
      announced = true;
      opts.log("INFO", "Play service listening", { port, pid: process.pid });
    },
    get lease() {
      return lease;
    },
    get ledger() {
      return ledger;
    },
    get broker() {
      return broker;
    },
    handle: (req, res, url, method) => handlePlayServiceRoutes(deps, req, res, url, method),
    close() {
      broker?.close();
      try {
        // A graceful stop: whatever still runs is interrupted, never silently lost.
        const interrupted = ledger?.recover();
        if (interrupted?.jobs.length)
          opts.log("WARN", "Play service stopping: jobs interrupted", interrupted);
        ledger?.compact();
      } catch {
        // The journal has everything.
      }
      if (announced && readPlayServiceInfo(opts.playDir)?.pid === process.pid) {
        fs.rmSync(playServiceFile(opts.playDir), { force: true });
      }
      announced = false;
      if (lease?.held) lease.release();
      broker = null;
      ledger = null;
    },
  };
}
