import crypto from "node:crypto";
import type { PlayOpenRequest } from "@prestyj/protocol";
import type { PlayLedger } from "@prestyj/engine/internal/core/play-ledger.js";
import type { AskUserPrompt } from "@prestyj/engine/internal/core/ask-user.js";
import { sanitizeText } from "./evidence.js";

/**
 * Plain questions in Play channels (captains' and coders' ask_user, the
 * requests tray) made reachable from the phone: listed by `GET
 * /play/v1/requests`, answered by `POST /play/v1/requests/:id/answer` with a
 * `control` grant `{channelId, action:"answer", requestHash}`. Each one's
 * lifecycle is a ledger event (`request.opened`, `request.answered`,
 * `request.closed`) so Pew can notify. A coder's risky-step confirmation is
 * listed (`riskyStep:true`) but never answerable this way.
 */

/** A live session's view the requests need (the daemon's Play sessions). */
export interface PlayRequestSession {
  id: string;
  playChannelId: string | null;
  playProject: string | null;
  openAsks: () => AskUserPrompt[];
  /** Answer one open question; false when it isn't open any more. */
  answerAsk: (askId: string, answers: Record<string, string | string[]>, via?: string) => boolean;
}

export interface PlayRequestsDeps {
  ledger: () => PlayLedger | null;
  sessions: () => Iterable<PlayRequestSession>;
  secrets?: () => readonly string[];
  now?: () => Date;
}

export type PlayRequestAnswers = Record<string, string | string[]>;

/** Stable, opaque, url-safe id of one question in one session. */
export function playRequestId(sessionId: string, askId: string): string {
  return `pq_${crypto.createHash("sha256").update(`${sessionId}\n${askId}`).digest("hex").slice(0, 24)}`;
}

/**
 * A coder's risky-step confirmation (play-agent/job-gate.ts via the sidecar's
 * askUser): one confirm question `approve`, "Allow the … coder: …?". Fail
 * closed: a plain question that looks like one is merely not answerable remotely.
 */
export function isRiskyStepAsk(prompt: Pick<AskUserPrompt, "questions">): boolean {
  const [q, ...rest] = prompt.questions;
  return (
    !!q &&
    rest.length === 0 &&
    q.id === "approve" &&
    q.kind === "confirm" &&
    q.question.startsWith("Allow the ")
  );
}

/** Answers checked against the request's questions; an error string when invalid. */
export function checkAnswers(
  request: Pick<PlayOpenRequest, "questions">,
  raw: unknown,
): PlayRequestAnswers | string {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return "answers must be an object";
  const ids = new Set(request.questions.map((q) => q.id));
  const out: PlayRequestAnswers = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!ids.has(k)) return `unknown question id: ${k.slice(0, 80)}`;
    if (typeof v === "string" && v.length <= 4000) out[k] = v;
    else if (
      Array.isArray(v) &&
      v.length <= 50 &&
      v.every((x) => typeof x === "string" && x.length <= 1000)
    )
      out[k] = v as string[];
    else return `answer ${k} must be a string (≤ 4000) or a list of strings`;
  }
  if (Object.keys(out).length === 0) return "answers must answer at least one question";
  return out;
}

export function createPlayRequests(deps: PlayRequestsDeps) {
  const now = deps.now ?? (() => new Date());
  const secrets = () => deps.secrets?.() ?? [];
  /** Open requests seen (requestId → when first seen). */
  const known = new Map<string, { askedAt: string; channelId: string; sessionId: string }>();

  const list = (): PlayOpenRequest[] => {
    const out: PlayOpenRequest[] = [];
    for (const s of deps.sessions()) {
      if (!s.playChannelId) continue;
      for (const ask of s.openAsks()) {
        const requestId = playRequestId(s.id, ask.id);
        const first = ask.questions[0];
        const askedAt = known.get(requestId)?.askedAt ?? now().toISOString();
        out.push({
          requestId,
          channelId: s.playChannelId,
          sessionId: s.id,
          askId: ask.id,
          role: s.playProject ? "coder" : "captain",
          project: s.playProject,
          question: first?.question ?? "",
          options: (first?.options ?? []).map((o) => o.value ?? o.label),
          questions: ask.questions.map((q) => ({
            id: q.id,
            question: q.question,
            kind: q.kind,
            ...(q.detail ? { detail: q.detail } : {}),
            ...(q.options
              ? {
                  options: q.options.map((o) => ({
                    label: o.label,
                    ...(o.value !== undefined ? { value: o.value } : {}),
                  })),
                }
              : {}),
            ...(q.allowOther !== undefined ? { allowOther: q.allowOther } : {}),
          })),
          askedAt,
          riskyStep: isRiskyStepAsk(ask),
        });
      }
    }
    return out.sort((a, b) => a.askedAt.localeCompare(b.askedAt));
  };

  const brief = (r: Pick<PlayOpenRequest, "question">) => sanitizeText(r.question, secrets(), 300);

  return {
    list,
    /** Diff the open questions: new ones → request.opened; gone unanswered → request.closed. */
    sync(): void {
      const ledger = deps.ledger();
      const open = list();
      const ids = new Set(open.map((r) => r.requestId));
      for (const r of open) {
        if (known.has(r.requestId)) continue;
        known.set(r.requestId, {
          askedAt: r.askedAt,
          channelId: r.channelId,
          sessionId: r.sessionId,
        });
        ledger?.noteRequest("request.opened", `Question: ${brief(r)}`, {
          requestId: r.requestId,
          channelId: r.channelId,
          sessionId: r.sessionId,
          role: r.role,
          project: r.project,
          question: brief(r),
          options: r.options.slice(0, 20).map((o) => sanitizeText(o, secrets(), 200)),
          riskyStep: r.riskyStep,
          askedAt: r.askedAt,
        });
      }
      for (const [id, k] of [...known]) {
        if (ids.has(id)) continue;
        known.delete(id);
        ledger?.noteRequest("request.closed", "Question closed without an answer", {
          requestId: id,
          channelId: k.channelId,
          sessionId: k.sessionId,
        });
      }
    },
    /** A question was answered (from the desktop or the phone): request.answered, once. */
    answered(sessionId: string, askId: string, via: string): void {
      const requestId = playRequestId(sessionId, askId);
      const k = known.get(requestId);
      if (!k) return;
      known.delete(requestId);
      deps.ledger()?.noteRequest("request.answered", `Question answered (${via})`, {
        requestId,
        channelId: k.channelId,
        sessionId,
        via,
      });
    },
    /** Answer an open request (after its grant was verified); false when no longer open. */
    answer(requestId: string, answers: PlayRequestAnswers, via: string): boolean {
      for (const s of deps.sessions()) {
        if (!s.playChannelId) continue;
        const ask = s.openAsks().find((a) => playRequestId(s.id, a.id) === requestId);
        if (!ask) continue;
        // Seen now if the tray hadn't synced it yet, so request.answered still fires.
        if (!known.has(requestId)) {
          known.set(requestId, {
            askedAt: now().toISOString(),
            channelId: s.playChannelId,
            sessionId: s.id,
          });
        }
        return s.answerAsk(ask.id, answers, via);
      }
      return false;
    },
  };
}

export type PlayRequests = ReturnType<typeof createPlayRequests>;
