import path from "node:path";
import type { PlayChannel, PlayEvent } from "@prestyj/protocol";
import type { PlayLedger } from "@prestyj/engine/internal/core/play-ledger.js";
import type { PlayApprovalBroker } from "@prestyj/engine/internal/core/play-approvals.js";
import {
  createObjectiveChannel,
  readChannels,
  setChannelAbout,
  setChannelArchived,
  unreadProjects,
} from "@prestyj/engine/internal/core/play-channels.js";
import { PlayScheduler, type PlaySchedulerDeps } from "./scheduler.js";
import { authorizedNotice, objectiveBrief, planningPrompt } from "./objective-captain.js";

/**
 * Play objectives wired into Play's channels and captains (lease holder only):
 * - a submitted objective gets its own channel (`objectiveId` set, projects =
 *   the targets), its projects are described, then its captain plans;
 * - authorization, scope answers and job reports reach the captain;
 * - the scheduler runs authorized jobs (play-service/scheduler.ts);
 * - an ended objective's channel is archived.
 */

export const PLAY_FROM = "Play";

export interface PlayObjectiveWiringDeps {
  ledger: PlayLedger;
  broker: PlayApprovalBroker;
  /** `~/.ezcoder/play` (channels.json lives here). */
  playDir: string;
  /** `~/.ezcoder/worktrees`. */
  worktreesRoot: string;
  /** Queue project readers for a channel's undescribed projects. */
  readProjects: (channelId: string, folders: readonly string[]) => void;
  /** One turn for a channel's captain (play-mail's notifyLead). */
  notifyLead: (channelId: string, from: string, text: string) => Promise<void>;
  openCoder: PlaySchedulerDeps["openCoder"];
  /** Free Play-capable Fleet slots (jobs beyond this computer's share go there). */
  fleetSlots?: PlaySchedulerDeps["fleetSlots"];
  isLeaseHolder: () => boolean;
  secrets?: () => readonly string[];
  onChange?: () => void;
  log?: (message: string, data?: Record<string, unknown>) => void;
  /** How long the captain waits for project descriptions before planning anyway (default 3 min). */
  describeWaitMs?: number;
  pollMs?: number;
  tickMs?: number;
}

export interface PlayObjectiveWiring {
  readonly scheduler: PlayScheduler;
  start: () => void;
  stop: (abortLive?: boolean) => Promise<void>;
  /** Open the objective's channel and send its captain the planning turn (idempotent). */
  setupObjective: (objectiveId: string) => Promise<PlayChannel | null>;
  /** The objective id of a channel, when it's an objective channel. */
  objectiveOf: (channel: Pick<PlayChannel, "objectiveId">) => string | null;
  /** The captain's per-turn view of its objective, from the ledger. */
  captainBrief: (objectiveId: string) => string;
  /** Wait for pending setups and notices (tests). */
  idle: () => Promise<void>;
}

const ENDED = new Set(["cancelled", "verified"]);

export function createPlayObjectiveWiring(deps: PlayObjectiveWiringDeps): PlayObjectiveWiring {
  const { ledger } = deps;
  const log = deps.log ?? (() => {});
  const secrets = () => deps.secrets?.() ?? [];
  const pending = new Set<Promise<unknown>>();
  const setups = new Map<string, Promise<PlayChannel | null>>();
  let unsubscribe: (() => void) | null = null;

  const track = <T>(p: Promise<T>): Promise<T> => {
    pending.add(p);
    void p.finally(() => pending.delete(p)).catch(() => {});
    return p;
  };

  const channelOf = (objectiveId: string): string | null =>
    ledger.objective(objectiveId)?.channelId ?? null;

  const tell = (objectiveId: string, text: string): void => {
    const channelId = channelOf(objectiveId);
    if (!channelId) return;
    void track(
      deps
        .notifyLead(channelId, PLAY_FROM, text)
        .catch((error: unknown) =>
          log("message to the objective's captain failed", { objectiveId, error: String(error) }),
        ),
    );
  };

  const scheduler = new PlayScheduler({
    ledger,
    worktreesRoot: deps.worktreesRoot,
    broker: deps.broker,
    openCoder: deps.openCoder,
    ...(deps.fleetSlots ? { fleetSlots: deps.fleetSlots } : {}),
    notifyCaptain: tell,
    isLeaseHolder: deps.isLeaseHolder,
    secrets,
    log,
    ...(deps.tickMs ? { tickMs: deps.tickMs } : {}),
  });

  const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

  /** Wait until the channel's projects are described; then fill in any still missing. */
  const described = async (channel: PlayChannel, objectiveId: string): Promise<void> => {
    const unread = unreadProjects(channel);
    if (unread.length === 0) return;
    deps.readProjects(channel.id, unread);
    const end = Date.now() + (deps.describeWaitMs ?? 180_000);
    let left = unread;
    while (Date.now() < end) {
      const cur = (await readChannels(deps.playDir)).find((c) => c.id === channel.id);
      left = cur ? unreadProjects(cur) : [];
      if (left.length === 0) return;
      await sleep(deps.pollMs ?? 500);
    }
    // Readers too slow or failing: the target's own name lets the captain plan anyway.
    const targets = ledger.objective(objectiveId)?.proposal.targets ?? [];
    for (const folder of left) {
      const t = targets.find((x) => path.resolve(x.path) === path.resolve(folder));
      const about = `${t?.name ?? path.basename(folder)}: a ${t?.role ?? "target"} project of this objective (not described yet).`;
      await setChannelAbout(deps.playDir, channel.id, folder, about);
    }
  };

  const setupObjective = (objectiveId: string): Promise<PlayChannel | null> => {
    const running = setups.get(objectiveId);
    if (running) return running;
    const run = (async (): Promise<PlayChannel | null> => {
      const o = ledger.objective(objectiveId);
      if (!o || o.state !== "planning") return null;
      const made = await createObjectiveChannel(deps.playDir, {
        objectiveId,
        folders: o.proposal.targets.map((t) => t.path),
      });
      if (!made.ok) {
        log("objective channel failed", { objectiveId, error: made.error });
        ledger.failObjective(objectiveId, `Play couldn't open its channel: ${made.error}`);
        deps.onChange?.();
        return null;
      }
      if (o.channelId !== made.value.id) ledger.setChannel(objectiveId, made.value.id);
      deps.onChange?.();
      await described(made.value, objectiveId);
      const view = ledger.view(objectiveId);
      if (!view || view.state !== "planning") return made.value;
      await deps.notifyLead(made.value.id, PLAY_FROM, planningPrompt(view, secrets()));
      return made.value;
    })()
      .catch((error: unknown) => {
        log("objective setup failed", { objectiveId, error: String(error) });
        return null;
      })
      .finally(() => setups.delete(objectiveId));
    setups.set(objectiveId, run);
    return track(run);
  };

  const archive = (objectiveId: string): void => {
    const channelId = channelOf(objectiveId);
    if (!channelId) return;
    void track(setChannelArchived(deps.playDir, channelId, true).then(() => deps.onChange?.()));
  };

  const onEvent = (e: PlayEvent): void => {
    if (!deps.isLeaseHolder() || !e.objectiveId) return;
    const id = e.objectiveId;
    switch (e.type) {
      case "objective.created":
        void setupObjective(id);
        break;
      case "objective.authorized": {
        const view = ledger.view(id);
        if (view) tell(id, authorizedNotice(view));
        break;
      }
      case "objective.state":
        if (ENDED.has(String(e.data.to))) archive(id);
        break;
      case "approval.answered":
      case "approval.expired": {
        const a = e.approvalId ? ledger.approval(e.approvalId) : null;
        if (a?.kind === "scope") {
          tell(
            id,
            a.state === "approved"
              ? `Scope approved: ${a.action.summary}. You may start follow-up jobs there with start_job.`
              : `Scope request ${a.state}: ${a.action.summary}. Don't attempt that work another way; report what can't be delivered.`,
          );
        }
        break;
      }
      default:
        break;
    }
  };

  return {
    scheduler,
    start() {
      unsubscribe ??= ledger.subscribe(onEvent);
      scheduler.start();
      // Objectives submitted while no captain ran (or before a restart) still get planned.
      for (const o of ledger.openObjectives()) {
        if (o.state === "planning" && !o.plan) void setupObjective(o.objectiveId);
      }
    },
    async stop(abortLive = false) {
      unsubscribe?.();
      unsubscribe = null;
      await scheduler.stop(abortLive);
    },
    setupObjective,
    objectiveOf: (channel) => channel.objectiveId ?? null,
    captainBrief: (objectiveId) => {
      const view = ledger.view(objectiveId);
      return view ? objectiveBrief(view, secrets()) : "";
    },
    async idle() {
      while (pending.size) await Promise.all([...pending]);
      await scheduler.idle();
    },
  };
}
