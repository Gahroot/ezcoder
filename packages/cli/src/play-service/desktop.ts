import type {
  PlayApprovalRequest,
  PlayEvent,
  PlayGrant,
  PlayObjectiveView,
} from "@prestyj/protocol";
import type { PlayLedger } from "@prestyj/engine/internal/core/play-ledger.js";
import { mintGrant, readOperatorKey } from "@prestyj/engine/internal/core/play-ledger-grants.js";

/**
 * The desktop app's view of Play objectives (in `play_state`) and its answers
 * to their approval requests. A desktop answer is an operator click in the
 * EZ Coder app: Play mints the grant itself (`via:"desktop"`) with the paired
 * operator key and answers through the ledger like Pew does, so the same
 * request is consumed once (the second answer gets `not_pending`).
 */

export interface PlayDesktopState {
  objectives: PlayObjectiveView[];
  approvals: PlayApprovalRequest[];
  history: PlayEvent[];
}

export type PlayDesktopAnswer =
  { ok: true; approval: PlayApprovalRequest } | { ok: false; status: number; error: string };

export interface PlayDesktopDeps {
  playDir: string;
  ledger: () => PlayLedger | null;
  /** Events kept in `history` (newest last). */
  history?: number;
  /** Ended objectives still listed. */
  recentEnded?: number;
}

const ENDED = new Set(["cancelled", "verified"]);

/** The desktop's grant for one approval: decision (approve/deny), or scope (approve a scope request). */
export function desktopGrant(
  key: string,
  approval: PlayApprovalRequest,
  decision: "approve" | "deny",
  planHash: string | null,
  now = new Date(),
): PlayGrant {
  const operator = { id: "desktop", via: "desktop" as const };
  if (approval.kind === "scope" && decision === "approve") {
    return mintGrant(key, {
      kind: "scope",
      operator,
      now,
      subject: {
        objectiveId: approval.objectiveId,
        approvalId: approval.approvalId,
        addProjects: approval.addProjects ?? [],
        planHash,
      },
    });
  }
  return mintGrant(key, {
    kind: "decision",
    operator,
    now,
    subject: {
      approvalId: approval.approvalId,
      actionHash: approval.actionHash,
      sessionId: approval.sessionId,
      decision,
    },
  });
}

export function createPlayDesktopApprovals(deps: PlayDesktopDeps) {
  return {
    /** Objectives (open, plus a few recently ended), pending approvals, recent history. */
    state(): PlayDesktopState | null {
      const ledger = deps.ledger();
      if (!ledger) return null;
      const all = ledger.objectives().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      const open = all.filter((o) => !ENDED.has(o.state));
      const ended = all.filter((o) => ENDED.has(o.state)).slice(0, deps.recentEnded ?? 5);
      const objectives = [...open, ...ended].flatMap((o) => {
        const v = ledger.view(o.objectiveId);
        // The proposal's context stays in the ledger; the desktop shows the record.
        return v ? [{ ...v, proposal: { ...v.proposal, context: "" } }] : [];
      });
      const { events } = ledger.events(Math.max(0, ledger.lastSeq - (deps.history ?? 50)));
      return { objectives, approvals: ledger.approvals({ state: "pending" }), history: events };
    },
    /** Answer an objective approval from the desktop (an operator click). */
    answer(approvalId: string, decision: "approve" | "deny", answer?: string): PlayDesktopAnswer {
      const ledger = deps.ledger();
      if (!ledger) return { ok: false, status: 503, error: "The Play service isn't running here." };
      const approval = ledger.approval(approvalId);
      if (!approval) return { ok: false, status: 404, error: "unknown approval" };
      const key = readOperatorKey(deps.playDir);
      if (!key) {
        return {
          ok: false,
          status: 409,
          error: "No operator is paired with the Play service yet (pair Pew first).",
        };
      }
      const planHash = approval.objectiveId
        ? (ledger.objective(approval.objectiveId)?.planHash ?? null)
        : null;
      const grant = desktopGrant(key, approval, decision, planHash);
      const out = ledger.answerApproval(approvalId, grant, key, answer);
      if (!out.ok) return { ok: false, status: 409, error: out.error };
      return { ok: true, approval: out.value.approval };
    },
  };
}

export type PlayDesktopApprovals = ReturnType<typeof createPlayDesktopApprovals>;
