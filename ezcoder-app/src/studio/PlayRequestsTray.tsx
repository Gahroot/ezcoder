import { useState } from "react";
import { useRememberedToggle } from "./remembered-toggle";
import {
  answerPlayApproval,
  answerPlayRequest,
  type PlayApprovalRequest,
  type PlayAskQuestionView,
  type PlayChannelState,
  type PlayRequest,
  type PlayState,
} from "./agent";
import { DotCritter } from "./DotCritter";
import { folderName } from "./PlaySidebar";
import { coderCritter } from "./play-faces";
import { SolarIcon } from "./SolarIcon";
import { LEAD_CRITTER } from "./play-skin";

const YES = "Yes";
const NO = "No";

/** The quick answers a request offers in the tray: Approve/Reject, or its first few choices. */
export function quickAnswers(
  question: PlayAskQuestionView,
): Array<{ label: string; value: string; primary: boolean }> | null {
  if (question.kind === "confirm") {
    return [
      { label: "Reject", value: NO, primary: false },
      { label: "Approve", value: YES, primary: true },
    ];
  }
  if (question.kind === "choice" && question.options && question.options.length <= 3) {
    // The recommended answer goes last, where Approve sits.
    return question.options
      .map((o) => ({
        label: o.label,
        value: o.value ?? o.label,
        primary: o.recommended === true,
      }))
      .sort((a, b) => Number(a.primary) - Number(b.primary));
  }
  return null;
}

/** Where the tray is: a channel's captain (project null), or one coder session. */
export interface PlayTrayPlace {
  readonly channelId: string;
  readonly project: string | null;
  readonly sessionPath?: string | null;
}

/** The to-dos a place shows: a captain, its whole channel's; a coder, only its own session's. */
export function requestsFor(
  requests: readonly PlayRequest[],
  place: PlayTrayPlace | null,
): PlayRequest[] {
  if (!place) return [];
  return requests.filter((r) => {
    if (r.channelId !== place.channelId) return false;
    if (place.project === null) return true;
    if (r.project !== place.project) return false;
    return !place.sessionPath || !r.sessionPath || r.sessionPath === place.sessionPath;
  });
}

function samePath(a: string, b: string): boolean {
  const norm = (p: string): string => p.replace(/[\\/]+$/, "").replace(/\\/g, "/");
  return norm(a) === norm(b);
}

/** An objective's approvals a place shows: a captain, its whole channel's; a coder, its project's. */
export function approvalsFor(
  approvals: readonly PlayApprovalRequest[],
  place: PlayTrayPlace | null,
): PlayApprovalRequest[] {
  if (!place) return [];
  return approvals.filter(
    (a) =>
      a.state === "pending" &&
      a.channelId === place.channelId &&
      (place.project === null || samePath(a.project, place.project)),
  );
}

const RISK_LABELS: Record<string, string> = {
  push: "Push",
  merge: "Merge",
  deploy: "Deploy",
  destructive: "Destructive",
  credential: "Credentials",
  dependency: "Dependencies",
  external: "External comms",
  financial: "Financial",
};

/** An approval's risk class as a label: its class, or what kind of request it is. */
export function riskLabel(approval: PlayApprovalRequest): string {
  if (approval.riskClass) return RISK_LABELS[approval.riskClass] ?? approval.riskClass;
  return approval.kind === "scope" ? "Scope" : "Question";
}

/** Approving a risky step (push, merge, deploy…) takes a second, deliberate click. */
export function needsConfirm(approval: PlayApprovalRequest): boolean {
  return approval.kind === "risky" || Boolean(approval.riskClass);
}

/** "expires in 3h", "expires in 12m", or "expired". */
export function expiryLabel(expiresAt: string, now = Date.now()): string {
  const ms = Date.parse(expiresAt) - now;
  if (Number.isNaN(ms)) return "";
  if (ms <= 0) return "expired";
  const min = Math.ceil(ms / 60_000);
  if (min < 60) return `expires in ${min}m`;
  const h = Math.round(min / 60);
  return h < 48 ? `expires in ${h}h` : `expires in ${Math.round(h / 24)}d`;
}

/** One objective approval: what, why, what follows, its risk class and when it lapses. */
function ApprovalRow({
  approval,
  channels,
  busy,
  onAnswer,
}: {
  readonly approval: PlayApprovalRequest;
  readonly channels?: readonly PlayChannelState[];
  readonly busy: boolean;
  readonly onAnswer: (decision: "approve" | "deny") => void;
}): React.ReactElement {
  const [confirming, setConfirming] = useState(false);
  const risk = riskLabel(approval);
  const what =
    approval.kind === "scope" && approval.addProjects?.length
      ? `${approval.action.summary} (${approval.addProjects.map(folderName).join(", ")})`
      : approval.action.summary;
  return (
    <div className="play-tq play-tq-appr" data-confirm={confirming || undefined}>
      <DotCritter
        critter={coderCritter(
          channels,
          channels?.find((c) => c.id === approval.channelId),
          approval.project,
        )}
        size={24}
        mood="needs"
      />
      <div className="play-tq-t" title={approval.action.detail || undefined}>
        <b>{what}</b>
        <span>
          {folderName(approval.project)} · <em className="play-risk">{risk}</em> ·{" "}
          {expiryLabel(approval.expiresAt)}
        </span>
        {approval.why && <span title={approval.why}>Why: {approval.why}</span>}
        {approval.consequence && (
          <span title={approval.consequence}>Consequence: {approval.consequence}</span>
        )}
        {confirming && (
          <span className="play-tq-warn" role="alert">
            Approve this {risk.toLowerCase()} step? It runs as soon as you confirm.
          </span>
        )}
      </div>
      <div className="play-tq-acts">
        {confirming ? (
          <>
            <button
              type="button"
              className="key key-sm"
              disabled={busy}
              onClick={() => setConfirming(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="key key-sm primary"
              disabled={busy}
              onClick={() => onAnswer("approve")}
            >
              Yes, approve
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className="key key-sm"
              disabled={busy}
              onClick={() => onAnswer("deny")}
            >
              Deny
            </button>
            <button
              type="button"
              className="key key-sm primary"
              disabled={busy}
              onClick={() => (needsConfirm(approval) ? setConfirming(true) : onAnswer("approve"))}
            >
              Approve
            </button>
          </>
        )}
      </div>
    </div>
  );
}

/** The to-dos inbox, inside the message box above the input. */
export function PlayRequestsTray({
  state,
  place,
  onView,
}: {
  readonly state: PlayState | null;
  readonly place: PlayTrayPlace | null;
  /** Show the question where it was asked: here, or in the coder session asking it. */
  readonly onView: (request: PlayRequest) => void;
}): React.ReactElement | null {
  const [open, setOpen] = useRememberedToggle("play-requests-tray", true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const requests = requestsFor(state?.requests ?? [], place);
  const approvals = approvalsFor(state?.approvals ?? [], place);
  const count = requests.length + approvals.length;
  if (count === 0) return null;
  const decide = (approval: PlayApprovalRequest, decision: "approve" | "deny"): void => {
    setBusy(approval.approvalId);
    setError(null);
    void answerPlayApproval(approval.approvalId, decision)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(null));
  };
  const answer = (request: PlayRequest, questionId: string, value: string): void => {
    setBusy(request.askId);
    setError(null);
    void answerPlayRequest(request.sessionId, request.askId, { [questionId]: value })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(null));
  };
  return (
    <section className="play-tray" aria-label="Requests">
      <button
        type="button"
        className="play-tray-h"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="play-tray-mark" aria-hidden="true" />
        <span className="play-tray-ttl">Needs you</span>
        <span className="play-tray-cnt">
          {count} request{count === 1 ? "" : "s"}
        </span>
        <SolarIcon name="chev" className="play-tray-chev" />
      </button>
      {open && (
        <div className="play-tray-b">
          {approvals.map((approval) => (
            <ApprovalRow
              key={approval.approvalId}
              approval={approval}
              channels={state?.channels}
              busy={busy === approval.approvalId}
              onAnswer={(decision) => decide(approval, decision)}
            />
          ))}
          {requests.map((request) => {
            const channel = state?.channels.find((c) => c.id === request.channelId);
            // Who asked: the channel's captain, or the coder of a project in it.
            const who = request.project
              ? folderName(request.project)
              : (channel?.lead.name ?? "The captain");
            const face = request.project
              ? coderCritter(state?.channels, channel, request.project)
              : (channel?.lead.critter ?? LEAD_CRITTER);
            const first = request.questions[0];
            const quick = first && request.questions.length === 1 ? quickAnswers(first) : null;
            return (
              <div key={`${request.sessionId}:${request.askId}`} className="play-tq">
                <DotCritter critter={face} size={24} mood="needs" />
                {/* The question itself opens it where it was asked: no View key taking room. */}
                <button
                  type="button"
                  className="play-tq-t"
                  aria-label={`View ${who}'s question: ${first?.question ?? "A question"}`}
                  title={first?.detail ?? "View the question"}
                  onClick={() => onView(request)}
                >
                  <b>{first?.question ?? "A question"}</b>
                  <span>{who}</span>
                </button>
                <div className="play-tq-acts">
                  {quick &&
                    first &&
                    quick.map((q) => (
                      <button
                        key={q.value}
                        type="button"
                        className={`key key-sm${q.primary ? " primary" : ""}`}
                        disabled={busy === request.askId}
                        onClick={() => answer(request, first.id, q.value)}
                      >
                        {q.label}
                      </button>
                    ))}
                </div>
              </div>
            );
          })}
          {error && (
            <p className="play-tray-error" role="alert">
              Couldn't answer: {error}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
