import type { PlayApprovalRequest } from "@prestyj/protocol";
import type { ApprovalAnswer, GrantOutcome, PlayLedger } from "./play-ledger.js";

/**
 * The durable `PlayApprovalBroker` (play-approvals.ts) backed by the Play
 * ledger: a risky step becomes a persisted ApprovalRequest (with its
 * `approval.requested` event), the job blocks until a decision grant answers
 * it, `expiresAt` passes (= denial) or the caller aborts (= cancelled).
 * Denials are persisted on the job, so the same risk class is denied at once
 * from then on — across restarts too.
 *
 * Structurally compatible with `PlayApprovalBroker`; it doesn't import that
 * module so the ledger builds on its own.
 */

/** Same shape as play-approvals.ts `PlayRiskyAsk`. */
export interface PlayLedgerRiskyAsk {
  objectiveId: string;
  jobId: string;
  channelId: string;
  sessionId: string;
  project: string;
  riskClass: string;
  summary: string;
  detail: string;
  why: string;
  consequence: string;
  blocksDelivery: boolean;
}

export type PlayLedgerApprovalOutcome = "approved" | "denied" | "expired" | "cancelled";

export interface PlayLedgerBroker {
  requestRisky(ask: PlayLedgerRiskyAsk, signal?: AbortSignal): Promise<PlayLedgerApprovalOutcome>;
  deniedClasses(jobId: string): readonly string[];
  /** Verify a decision/scope grant against the request and answer it (Pew, desktop). */
  answer(
    approvalId: string,
    grant: unknown,
    key: string | null,
    answer?: string,
  ): GrantOutcome<ApprovalAnswer>;
  /** Pending requests. */
  list(state?: PlayApprovalRequest["state"]): PlayApprovalRequest[];
  /** Cancel every pending request of a job (cancel/pause from outside the ledger). */
  cancelJob(jobId: string): number;
  /** Stop timers and listeners; pending waiters resolve `cancelled`. */
  close(): void;
}

export interface PlayLedgerBrokerOptions {
  /** Max timer delay; expiry is re-checked at least this often (default 1 h). */
  maxTimerMs?: number;
  log?: (message: string, data?: Record<string, unknown>) => void;
}

const OUTCOME: Record<
  Exclude<PlayApprovalRequest["state"], "pending">,
  PlayLedgerApprovalOutcome
> = {
  approved: "approved",
  denied: "denied",
  expired: "expired",
  cancelled: "cancelled",
};

export function createLedgerApprovalBroker(
  ledger: PlayLedger,
  opts: PlayLedgerBrokerOptions = {},
): PlayLedgerBroker {
  const maxTimer = opts.maxTimerMs ?? 60 * 60_000;
  const waiters = new Map<string, (o: PlayLedgerApprovalOutcome) => void>();
  const timers = new Map<string, NodeJS.Timeout>();

  const settleFromLedger = (approvalId: string): void => {
    const resolve = waiters.get(approvalId);
    if (!resolve) return;
    const a = ledger.approval(approvalId);
    if (!a || a.state === "pending") return;
    waiters.delete(approvalId);
    const t = timers.get(approvalId);
    if (t) clearTimeout(t);
    timers.delete(approvalId);
    resolve(OUTCOME[a.state]);
  };

  // Any close — answer over HTTP, expiry, control cancel/pause, recovery — resolves the waiter.
  const unsubscribe = ledger.subscribe((e) => {
    if (e.approvalId && (e.type === "approval.answered" || e.type === "approval.expired")) {
      settleFromLedger(e.approvalId);
    }
  });

  const arm = (approvalId: string, expiresAt: string): void => {
    const delay = Math.max(0, Math.min(maxTimer, Date.parse(expiresAt) - Date.now()));
    const timer = setTimeout(() => {
      timers.delete(approvalId);
      try {
        ledger.expireApprovals();
      } catch (error) {
        opts.log?.("expiring Play approvals failed", { error: String(error) });
      }
      const a = ledger.approval(approvalId);
      if (a?.state === "pending") arm(approvalId, a.expiresAt);
      else settleFromLedger(approvalId);
    }, delay);
    timer.unref?.();
    timers.set(approvalId, timer);
  };

  return {
    deniedClasses: (jobId) => ledger.job(jobId)?.deniedClasses ?? [],
    requestRisky(ask, signal) {
      if (signal?.aborted) return Promise.resolve("cancelled");
      let created: { approval: PlayApprovalRequest; autoDenied: boolean };
      try {
        created = ledger.requestApproval({
          kind: "risky",
          objectiveId: ask.objectiveId,
          jobId: ask.jobId,
          channelId: ask.channelId,
          sessionId: ask.sessionId,
          askId: `risky-${Date.now().toString(36)}`,
          project: ask.project,
          riskClass: ask.riskClass,
          action: { summary: ask.summary, detail: ask.detail },
          why: ask.why,
          consequence: ask.consequence,
          blocksDelivery: ask.blocksDelivery,
          options: ["approve", "deny"],
        });
      } catch (error) {
        // No record (unknown job, ledger failure): never let the step through.
        opts.log?.("raising a Play approval failed", { error: String(error) });
        return Promise.resolve("denied");
      }
      if (created.autoDenied) return Promise.resolve("denied");
      const id = created.approval.approvalId;
      const done = new Promise<PlayLedgerApprovalOutcome>((resolve) => waiters.set(id, resolve));
      arm(id, created.approval.expiresAt);
      signal?.addEventListener(
        "abort",
        () => {
          ledger.cancelApproval(id);
          settleFromLedger(id);
        },
        { once: true },
      );
      return done;
    },
    answer(approvalId, grant, key, answer) {
      const out = ledger.answerApproval(approvalId, grant, key, answer);
      if (out.ok) settleFromLedger(approvalId);
      return out;
    },
    list: (state) => ledger.approvals(state ? { state } : {}),
    cancelJob(jobId) {
      let n = 0;
      for (const a of ledger.approvals({ state: "pending" })) {
        if (a.jobId === jobId && ledger.cancelApproval(a.approvalId)) {
          settleFromLedger(a.approvalId);
          n++;
        }
      }
      return n;
    },
    close() {
      unsubscribe();
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
      for (const resolve of waiters.values()) resolve("cancelled");
      waiters.clear();
    },
  };
}
