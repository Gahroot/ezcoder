import type http from "node:http";
import type { PlayChannel } from "@prestyj/protocol";
import { PlayLedger } from "@prestyj/engine/internal/core/play-ledger.js";
import {
  createLedgerApprovalBroker,
  type PlayLedgerBroker,
} from "@prestyj/engine/internal/core/play-ledger-broker.js";
import {
  acquirePlayLease,
  type PlayLease,
} from "@prestyj/engine/internal/core/play-ledger-lease.js";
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

export interface PlayServiceRuntimeOptions {
  playDir: string;
  channels: () => Promise<PlayChannel[]>;
  messageCaptain: (channelId: string, text: string) => Promise<void>;
  log: (level: "INFO" | "WARN", message: string, data?: Record<string, unknown>) => void;
  env?: NodeJS.ProcessEnv;
}

export interface PlayServiceRuntime {
  readonly lease: PlayLease | null;
  readonly ledger: PlayLedger | null;
  readonly broker: PlayLedgerBroker | null;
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
  const deps: PlayServiceRoutesDeps = {
    playDir: opts.playDir,
    version: CLI_VERSION,
    persistent,
    ledger: () => (lease?.held && lease.stillHeld() ? ledger : null),
    broker: () => broker,
    channels: opts.channels,
    messageCaptain: opts.messageCaptain,
  };
  return {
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
        ledger?.compact();
      } catch {
        // The journal has everything.
      }
      if (lease?.held) lease.release();
      broker = null;
      ledger = null;
    },
  };
}
