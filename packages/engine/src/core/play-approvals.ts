import { createHash, randomBytes } from "node:crypto";
import type { PlayApprovalKind, PlayApprovalRequest } from "@prestyj/protocol";
import type { PlayRiskClass } from "./play-gate.js";

/**
 * Play approvals for objective work: a risky step (or a question, or a scope
 * change) becomes one ApprovalRequest that the desktop tray and Pew both
 * answer. The job waits, blocked, until it's answered or `expiresAt` passes
 * (expiry is a denial). A denied risk class is remembered per job: later
 * requests of the same class in that job are denied at once, never re-asked.
 *
 * `PlayApprovalBroker` is the seam: the Play service's ledger implements it
 * durably; `createMemoryApprovalBroker` is the in-process version (tests, and
 * the default until the ledger is attached).
 */

/** Default wait for an objective job's approval (contract: 24 h). */
export const PLAY_APPROVAL_TTL_MS = 24 * 60 * 60 * 1000;

/** What the coder (and the captain, through its reply) hears after a denial. */
export const PLAY_DENIED_MESSAGE =
  "denied by operator — do not attempt an alternative path; report or request a scope change";

/** sha256 (lowercase hex) of kind, session id and the exact action detail. */
export function playActionHash(kind: PlayApprovalKind, sessionId: string, detail: string): string {
  return createHash("sha256").update(`${kind}\n${sessionId}\n${detail}`).digest("hex");
}

/** A new approval id: `pa_` + 26 lowercase base32 characters. */
export function newApprovalId(): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
  const bytes = randomBytes(26);
  let out = "pa_";
  for (const b of bytes) out += alphabet[b & 31];
  return out;
}

/** A risky step an objective job wants to take. */
export interface PlayRiskyAsk {
  objectiveId: string;
  jobId: string;
  channelId: string;
  sessionId: string;
  project: string;
  riskClass: PlayRiskClass;
  /** Short, e.g. "git push". */
  summary: string;
  /** The exact action: the command line, or the file and change. */
  detail: string;
  why: string;
  consequence: string;
  blocksDelivery: boolean;
}

export type PlayApprovalOutcome = "approved" | "denied" | "expired" | "cancelled";

export interface PlayApprovalBroker {
  /**
   * Raise an ApprovalRequest for a risky step and wait for its outcome. Denials
   * (and expiry) are recorded against the job's risk class by the broker.
   * Aborting `signal` (job cancelled/paused) cancels the request.
   */
  requestRisky(ask: PlayRiskyAsk, signal?: AbortSignal): Promise<PlayApprovalOutcome>;
  /** Risk classes already denied in this job. */
  deniedClasses(jobId: string): readonly string[];
}

export type PlayAnswerResult =
  { ok: true; request: PlayApprovalRequest } | { ok: false; error: "not_pending" | "unknown" };

export interface MemoryApprovalBroker extends PlayApprovalBroker {
  /** Every request, newest last. */
  list(state?: PlayApprovalRequest["state"]): PlayApprovalRequest[];
  get(approvalId: string): PlayApprovalRequest | undefined;
  /** Answer a pending request (the caller has checked the grant). Second answers get not_pending. */
  answer(
    approvalId: string,
    decision: "approve" | "deny",
    via: string,
    answer?: string,
  ): PlayAnswerResult;
  /** Cancel every pending request of a job (cancel/pause). */
  cancelJob(jobId: string): number;
  /** Record a denial without a request (e.g. restored from the ledger). */
  recordDenial(jobId: string, riskClass: string): void;
}

export interface MemoryApprovalBrokerOptions {
  ttlMs?: number;
  now?: () => Date;
  /** A request was raised, answered, expired or cancelled. */
  onChange?: (request: PlayApprovalRequest) => void;
  /** A job's class was denied (persist it; tell the captain). */
  onDenied?: (jobId: string, riskClass: string, request: PlayApprovalRequest) => void;
}

export function createMemoryApprovalBroker(
  options: MemoryApprovalBrokerOptions = {},
): MemoryApprovalBroker {
  const ttl = options.ttlMs ?? PLAY_APPROVAL_TTL_MS;
  const now = options.now ?? (() => new Date());
  const requests = new Map<string, PlayApprovalRequest>();
  const waiters = new Map<string, (outcome: PlayApprovalOutcome) => void>();
  const timers = new Map<string, NodeJS.Timeout>();
  const denied = new Map<string, Set<string>>();

  const deny = (jobId: string, cls: string) => {
    let set = denied.get(jobId);
    if (!set) denied.set(jobId, (set = new Set()));
    set.add(cls);
  };

  const settle = (
    id: string,
    state: Exclude<PlayApprovalRequest["state"], "pending">,
    via?: string,
    answer?: string,
  ) => {
    const req = requests.get(id);
    if (!req || req.state !== "pending") return false;
    req.state = state;
    req.answeredAt = now().toISOString();
    if (via) req.answeredVia = via;
    if (answer !== undefined) req.answer = answer;
    const timer = timers.get(id);
    if (timer) clearTimeout(timer);
    timers.delete(id);
    if ((state === "denied" || state === "expired") && req.jobId && req.riskClass) {
      deny(req.jobId, req.riskClass);
      options.onDenied?.(req.jobId, req.riskClass, req);
    }
    options.onChange?.(req);
    const outcome: PlayApprovalOutcome = state;
    waiters.get(id)?.(outcome);
    waiters.delete(id);
    return true;
  };

  return {
    deniedClasses: (jobId) => [...(denied.get(jobId) ?? [])],
    recordDenial: deny,
    requestRisky(ask, signal) {
      if (denied.get(ask.jobId)?.has(ask.riskClass)) return Promise.resolve("denied");
      if (signal?.aborted) return Promise.resolve("cancelled");
      const created = now();
      const req: PlayApprovalRequest = {
        approvalId: newApprovalId(),
        kind: "risky",
        objectiveId: ask.objectiveId,
        jobId: ask.jobId,
        channelId: ask.channelId,
        sessionId: ask.sessionId,
        askId: `risky-${requests.size + 1}`,
        project: ask.project,
        riskClass: ask.riskClass,
        action: { summary: ask.summary, detail: ask.detail },
        why: ask.why,
        consequence: ask.consequence,
        blocksDelivery: ask.blocksDelivery,
        actionHash: playActionHash("risky", ask.sessionId, ask.detail),
        options: ["approve", "deny"],
        state: "pending",
        createdAt: created.toISOString(),
        expiresAt: new Date(created.getTime() + ttl).toISOString(),
      };
      requests.set(req.approvalId, req);
      const done = new Promise<PlayApprovalOutcome>((resolve) => {
        waiters.set(req.approvalId, resolve);
      });
      const timer = setTimeout(() => settle(req.approvalId, "expired"), ttl);
      timer.unref?.();
      timers.set(req.approvalId, timer);
      signal?.addEventListener("abort", () => settle(req.approvalId, "cancelled"), { once: true });
      options.onChange?.(req);
      return done;
    },
    list: (state) => [...requests.values()].filter((r) => !state || r.state === state),
    get: (id) => requests.get(id),
    answer(id, decision, via, answer) {
      const req = requests.get(id);
      if (!req) return { ok: false, error: "unknown" };
      if (req.state !== "pending") return { ok: false, error: "not_pending" };
      if (Date.parse(req.expiresAt) <= now().getTime()) {
        settle(id, "expired");
        return { ok: false, error: "not_pending" };
      }
      settle(id, decision === "approve" ? "approved" : "denied", via, answer);
      return { ok: true, request: req };
    },
    cancelJob(jobId) {
      let n = 0;
      for (const r of requests.values()) {
        if (r.jobId === jobId && r.state === "pending" && settle(r.approvalId, "cancelled")) n++;
      }
      return n;
    },
  };
}
