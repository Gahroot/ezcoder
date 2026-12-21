import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import type { PlayChannel, PlayEvent, PlayOpenRequest, PlayServiceHealth } from "@prestyj/protocol";
import {
  PlayLedgerError,
  type GrantOutcome,
  type ControlResult,
  type PlayLedger,
} from "@prestyj/engine/internal/core/play-ledger.js";
import type { PlayLedgerBroker } from "@prestyj/engine/internal/core/play-ledger-broker.js";
import { pairOperator, readOperatorKey } from "@prestyj/engine/internal/core/play-ledger-grants.js";
import { readCappedBody } from "../utils/http-body.js";
import { reviewedView } from "./proof.js";
import { checkAnswers } from "./requests.js";

/**
 * The Play service's HTTP API (`/play/v1/*`, ARCHITECTURE §3). Authorization
 * is the operator's grants (verified by the ledger); the service token check
 * stays the sidecar's (or `deps.authorized`). JSON bodies ≤ 256 KB, no CORS.
 */

export const PLAY_API_MAX_BODY = 256 * 1024;
/**
 * What this service supports (`GET /play/v1/health` `features`): Pew gates
 * its UI on these instead of comparing versions.
 */
export const PLAY_SERVICE_FEATURES = [
  "objectives",
  "approvals",
  "channels",
  "requests",
  "artifacts.v2",
  "login-item",
  "proof.v1",
] as const;
export const PLAY_ARTIFACT_MAX_BYTES = 25 * 1024 * 1024;
const MAX_MESSAGE_CHARS = 20_000;

export interface PlayServiceRoutesDeps {
  /** `~/.ezcoder/play`. */
  playDir: string;
  version: string;
  persistent: boolean;
  /** The ledger, or null when this process doesn't hold the Play lease. */
  ledger: () => PlayLedger | null;
  broker: () => PlayLedgerBroker | null;
  /** The service-token check; omit when the caller already checked. */
  authorized?: (req: http.IncomingMessage) => boolean;
  /** Play channels (captains), for the channel list. */
  channels: () => Promise<PlayChannel[]>;
  /** Deliver an operator message to a channel's captain (after the grant is verified). */
  messageCaptain: (channelId: string, text: string) => Promise<void>;
  /** True when `dir` is a git repository's checkout (default: has a `.git`). */
  isGitRepo?: (dir: string) => boolean;
  /** Hooks for the runtime (planning, aborting live jobs, scheduling). */
  onObjectiveCreated?: (objectiveId: string) => void;
  onAuthorized?: (objectiveId: string) => void;
  onControl?: (result: ControlResult) => void;
  /** Plain questions in Play channels (the requests tray), for the phone. */
  requests?: () => PlayOpenRequest[];
  /** Answer an open request after its control grant was verified; false when no longer open. */
  answerRequest?: (
    requestId: string,
    answers: Record<string, string | string[]>,
    via: string,
  ) => boolean;
  /** SSE keep-alive comment interval (tests shorten it). */
  heartbeatMs?: number;
  /**
   * Stop the service gracefully (running jobs → interrupted, lease released).
   * `POST /play/v1/shutdown`: how `play-service stop` stops it on every OS
   * (Windows has no SIGTERM). Absent = 404.
   */
  shutdown?: () => void;
}

function send(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

function defaultIsGitRepo(dir: string): boolean {
  return fs.existsSync(path.join(dir, ".git"));
}

/** A content type from the file's first bytes. */
export function sniffContentType(head: Buffer): string {
  const starts = (sig: number[], at = 0) => sig.every((b, i) => head[at + i] === b);
  if (starts([0x89, 0x50, 0x4e, 0x47])) return "image/png";
  if (starts([0xff, 0xd8, 0xff])) return "image/jpeg";
  if (starts([0x47, 0x49, 0x46, 0x38])) return "image/gif";
  if (starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8)) return "image/webp";
  if (starts([0x66, 0x74, 0x79, 0x70], 4)) {
    const brand = head.subarray(8, 12).toString("latin1");
    return brand.startsWith("qt") ? "video/quicktime" : "video/mp4";
  }
  if (starts([0x1a, 0x45, 0xdf, 0xa3])) return "video/webm";
  if (starts([0x25, 0x50, 0x44, 0x46])) return "application/pdf";
  if (head.length && !head.includes(0)) {
    const text = head.toString("utf8");
    if (!text.includes("\uFFFD"))
      return text.trimStart().startsWith("{") ? "application/json" : "text/plain; charset=utf-8";
  }
  return "application/octet-stream";
}

function grantResult<T>(
  res: http.ServerResponse,
  out: GrantOutcome<T>,
  ok: (v: T) => unknown,
  status = 200,
): T | null {
  if (!out.ok) {
    send(res, 409, { error: out.error, detail: out.detail });
    return null;
  }
  send(res, status, ok(out.value));
  return out.value;
}

/** Handle a `/play/v1` request; false when the url isn't one. */
export function handlePlayServiceRoutes(
  deps: PlayServiceRoutesDeps,
  req: http.IncomingMessage,
  res: http.ServerResponse,
  rawUrl: string,
  method: string,
): boolean {
  if (rawUrl !== "/play/v1" && !rawUrl.startsWith("/play/v1/") && !rawUrl.startsWith("/play/v1?")) {
    return false;
  }
  if (deps.authorized && !deps.authorized(req)) {
    send(res, 401, { error: "unauthorized" });
    return true;
  }
  const url = new URL(rawUrl, "http://127.0.0.1");
  const parts = url.pathname.split("/").filter(Boolean).slice(2).map(decodeURIComponent);
  const route = `${method} /${parts.map((p, i) => (i % 2 === 1 && parts.length > 1 && i < 3 ? ":id" : p)).join("/")}`;

  const fail = (error: unknown): void => {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    if (error instanceof PlayLedgerError) {
      const status =
        error.code === "not_found"
          ? 404
          : error.code === "invalid"
            ? 400
            : error.code === "corrupt"
              ? 500
              : 409;
      send(res, status, { error: error.code, detail: error.message });
      return;
    }
    send(res, 500, {
      error: "internal",
      detail: error instanceof Error ? error.message : String(error),
    });
  };

  const withBody = (handle: (body: Record<string, unknown>) => void | Promise<void>): void => {
    void readCappedBody(req, res, PLAY_API_MAX_BODY).then(async (raw) => {
      if (raw === null) return;
      let body: unknown;
      try {
        body = raw.trim() ? JSON.parse(raw) : {};
      } catch {
        send(res, 400, { error: "invalid", detail: "invalid JSON body" });
        return;
      }
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        send(res, 400, { error: "invalid", detail: "body must be a JSON object" });
        return;
      }
      try {
        await handle(body as Record<string, unknown>);
      } catch (error) {
        fail(error);
      }
    });
  };

  const ledger = deps.ledger();
  const key = (): string | null => readOperatorKey(deps.playDir);

  if (route === "GET /health") {
    const health: PlayServiceHealth = {
      version: deps.version,
      schemaVersion: 1,
      leaseHolder: ledger !== null,
      runningJobs: ledger ? ledger.liveJobs().length : 0,
      persistent: deps.persistent,
      pid: process.pid,
      features: [...PLAY_SERVICE_FEATURES],
    };
    send(res, 200, health);
    return true;
  }

  if (route === "POST /pair") {
    withBody((body) => {
      const k = pairOperator(deps.playDir, body.rotate === true);
      if (!k) send(res, 409, { error: "already_paired" });
      else send(res, 200, { key: k });
    });
    return true;
  }

  if (route === "POST /shutdown" && deps.shutdown) {
    const stop = deps.shutdown;
    withBody((body) => {
      const running = ledger ? ledger.liveJobs().length : 0;
      if (running > 0 && body.force !== true) {
        send(res, 409, { error: "jobs_running", runningJobs: running });
        return;
      }
      send(res, 202, { ok: true, pid: process.pid });
      // After the answer is out.
      res.on("finish", () => setTimeout(stop, 50));
    });
    return true;
  }

  if (!ledger) {
    send(res, 503, {
      error: "not_lease_holder",
      detail: "this process doesn't run the Play service",
    });
    return true;
  }

  const review = (id: string) => reviewedView(ledger, id, () => deps.ledger() === ledger);
  try {
    switch (route) {
      case "POST /objectives":
        withBody((body) => {
          const proposal = body.proposal as { targets?: unknown } | undefined;
          const targets = Array.isArray(proposal?.targets) ? proposal.targets : [];
          const isRepo = deps.isGitRepo ?? defaultIsGitRepo;
          for (const t of targets) {
            const p = (t as { path?: unknown } | null)?.path;
            if (typeof p === "string" && path.isAbsolute(p) && !isRepo(p)) {
              send(res, 400, { error: "invalid", detail: `target is not a git repository: ${p}` });
              return;
            }
          }
          const out = ledger.submit(body.proposal, body.grant, key());
          const value = grantResult(
            res,
            out,
            (v) => ledger.view(v.objective.objectiveId),
            out.ok && out.value.created ? 201 : 200,
          );
          if (value?.created) deps.onObjectiveCreated?.(value.objective.objectiveId);
        });
        return true;
      case "GET /objectives":
        void (async () => {
          const objectives = [];
          for (const o of ledger.objectives()) objectives.push(await review(o.objectiveId));
          send(res, 200, { objectives });
        })().catch(fail);
        return true;
      case "GET /objectives/:id": {
        void review(parts[1]!)
          .then((view) => {
            if (!view) send(res, 404, { error: "not_found" });
            else send(res, 200, view);
          })
          .catch(fail);
        return true;
      }
      case "POST /objectives/:id/authorize":
      case "POST /objectives/:id/control":
      case "POST /objectives/:id/verify": {
        const id = parts[1]!;
        if (!ledger.objective(id)) {
          send(res, 404, { error: "not_found" });
          return true;
        }
        withBody(async (body) => {
          if (parts[2] === "authorize") {
            if (grantResult(res, ledger.authorize(id, body.grant, key()), () => ledger.view(id))) {
              deps.onAuthorized?.(id);
            }
          } else if (parts[2] === "control") {
            const done = grantResult(res, ledger.control(id, body.grant, key()), (v) => ({
              ...ledger.view(id),
              abort: v.abort,
            }));
            // The ledger already closed the objective's pending approvals (waiters resolve).
            if (done) deps.onControl?.(done);
          } else {
            const checked = await review(id);
            if (deps.ledger() !== ledger) return send(res, 503, { error: "not_lease_holder" });
            grantResult(
              res,
              ledger.verify(
                id,
                body.grant,
                key(),
                checked?.evidence.current ? checked.evidenceHash : null,
              ),
              () => ledger.view(id),
            );
          }
        });
        return true;
      }
      case "GET /approvals": {
        const state = url.searchParams.get("state");
        const states = ["pending", "approved", "denied", "expired", "cancelled"] as const;
        const filter = states.find((s) => s === state);
        if (state && !filter) {
          send(res, 400, { error: "invalid", detail: "unknown state" });
          return true;
        }
        send(res, 200, { approvals: ledger.approvals(filter ? { state: filter } : {}) });
        return true;
      }
      case "POST /approvals/:id/answer": {
        const id = parts[1]!;
        if (!ledger.approval(id)) {
          send(res, 404, { error: "not_found" });
          return true;
        }
        withBody((body) => {
          const answer = typeof body.answer === "string" ? body.answer.slice(0, 4000) : undefined;
          const broker = deps.broker();
          const out = broker
            ? broker.answer(id, body.grant, key(), answer)
            : ledger.answerApproval(id, body.grant, key(), answer);
          grantResult(res, out, (v) => ({ approval: v.approval, decision: v.decision }));
        });
        return true;
      }
      case "GET /requests":
        send(res, 200, { requests: deps.requests?.() ?? [] });
        return true;
      case "POST /requests/:id/answer": {
        const requestId = parts[1]!;
        withBody((body) => {
          const request = deps.requests?.().find((r) => r.requestId === requestId);
          if (!request || !deps.answerRequest) {
            send(res, 404, { error: "not_found", detail: "no open request with that id" });
            return;
          }
          if (request.riskyStep) {
            // Risky steps are never answered with a control grant.
            send(res, 409, {
              error: "risky_step",
              detail: "a risky-step confirmation can't be answered with an answer grant",
            });
            return;
          }
          const answers = checkAnswers(request, body.answers);
          if (typeof answers === "string") {
            send(res, 400, { error: "invalid", detail: answers });
            return;
          }
          const out = ledger.authorizeRequestAnswer(
            request.channelId,
            requestId,
            answers,
            body.grant,
            key(),
          );
          if (!out.ok) {
            send(res, 409, { error: out.error, detail: out.detail });
            return;
          }
          if (!deps.answerRequest(requestId, answers, out.value.via)) {
            send(res, 409, { error: "not_pending", detail: "the question is no longer open" });
            return;
          }
          send(res, 200, { ok: true, requestId, channelId: request.channelId });
        });
        return true;
      }
      case "GET /events":
        streamEvents(deps, ledger, req, res, url);
        return true;
      case "GET /artifacts": {
        const objectiveId = url.searchParams.get("objectiveId") ?? undefined;
        const jobId = url.searchParams.get("jobId") ?? undefined;
        send(res, 200, {
          artifacts: ledger.artifactList({
            ...(objectiveId ? { objectiveId } : {}),
            ...(jobId ? { jobId } : {}),
          }),
        });
        return true;
      }
      case "GET /artifacts/:id":
        sendArtifact(deps, ledger, res, parts[1]!);
        return true;
      case "GET /channels":
        void deps
          .channels()
          .then((channels) =>
            send(res, 200, {
              channels: channels.map((c) => ({
                id: c.id,
                name: c.name,
                folders: c.folders,
                objectiveId: c.objectiveId ?? null,
                archived: c.archived ?? false,
                jobs: c.jobs.length,
              })),
            }),
          )
          .catch(fail);
        return true;
      case "POST /channels/:id/message": {
        const channelId = parts[1]!;
        withBody(async (body) => {
          const text = body.text;
          if (typeof text !== "string" || !text.trim() || text.length > MAX_MESSAGE_CHARS) {
            send(res, 400, {
              error: "invalid",
              detail: `text must be 1–${MAX_MESSAGE_CHARS} chars`,
            });
            return;
          }
          const channels = await deps.channels();
          if (!channels.some((c) => c.id === channelId)) {
            send(res, 404, { error: "not_found" });
            return;
          }
          const out = ledger.authorizeMessage(channelId, text, body.grant, key());
          if (!out.ok) {
            send(res, 409, { error: out.error, detail: out.detail });
            return;
          }
          await deps.messageCaptain(channelId, text);
          send(res, 202, { ok: true, channelId });
        });
        return true;
      }
      default:
        send(res, 404, { error: "not_found", detail: "unknown /play/v1 route" });
        return true;
    }
  } catch (error) {
    fail(error);
    return true;
  }
}

function streamEvents(
  deps: PlayServiceRoutesDeps,
  ledger: PlayLedger,
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
): void {
  const lastId = req.headers["last-event-id"];
  const afterRaw = url.searchParams.get("after") ?? (typeof lastId === "string" ? lastId : "0");
  const after = Number.parseInt(afterRaw, 10);
  if (!Number.isFinite(after) || after < 0) {
    send(res, 400, { error: "invalid", detail: "after must be a non-negative integer" });
    return;
  }
  if (url.searchParams.get("once") === "1") {
    const limit = Math.min(
      1000,
      Math.max(1, Number.parseInt(url.searchParams.get("limit") ?? "500", 10) || 500),
    );
    send(res, 200, ledger.events(after, limit));
    return;
  }
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-store",
    connection: "keep-alive",
  });
  let cursor = after;
  const write = (e: PlayEvent): void => {
    if (e.seq <= cursor) return;
    cursor = e.seq;
    res.write(`id: ${e.seq}\nevent: play\ndata: ${JSON.stringify(e)}\n\n`);
  };
  const page = ledger.events(after, 10_000);
  if (page.truncated)
    res.write(`event: truncated\ndata: ${JSON.stringify({ lastSeq: page.lastSeq })}\n\n`);
  // Subscribe before draining the backlog so nothing falls between.
  const unsubscribe = ledger.subscribe(write);
  for (const e of page.events) write(e);
  const beat = setInterval(() => res.write(": keep-alive\n\n"), deps.heartbeatMs ?? 25_000);
  beat.unref?.();
  const stop = (): void => {
    clearInterval(beat);
    unsubscribe();
  };
  req.on("close", stop);
  res.on("close", stop);
}

function sendArtifact(
  deps: PlayServiceRoutesDeps,
  ledger: PlayLedger,
  res: http.ServerResponse,
  id: string,
): void {
  const artifact = ledger.artifact(id);
  if (!artifact) {
    send(res, 404, { error: "not_found" });
    return;
  }
  if (artifact.kind === "preview") {
    // A link only: Play never fetches it.
    if (!artifact.url) {
      send(res, 404, { error: "not_found", detail: "preview has no url" });
      return;
    }
    res.writeHead(200, {
      "content-type": "text/uri-list; charset=utf-8",
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
    });
    res.end(`${artifact.url}\r\n`);
    return;
  }
  const dir = path.join(deps.playDir, "artifacts", artifact.objectiveId);
  // report_evidence stores the bytes under the artifact's id; older files under its name.
  const byId = path.join(dir, path.basename(artifact.id));
  const file = fs.existsSync(byId) ? byId : path.join(dir, path.basename(artifact.name));
  let fd: number;
  try {
    // No following links out of the artifacts folder.
    const real = fs.realpathSync(file);
    if (!real.startsWith(fs.realpathSync(dir) + path.sep)) throw new Error("outside");
    fd = fs.openSync(real, "r");
  } catch {
    send(res, 404, { error: "not_found", detail: "artifact file is missing" });
    return;
  }
  try {
    const size = fs.fstatSync(fd).size;
    if (size > PLAY_ARTIFACT_MAX_BYTES) {
      send(res, 413, { error: "too_large", detail: "artifact exceeds 25 MB" });
      return;
    }
    const bytes = Buffer.alloc(size);
    let read = 0;
    while (read < size) {
      const n = fs.readSync(fd, bytes, read, size - read, read);
      if (n === 0) break;
      read += n;
    }
    const sniffed = sniffContentType(bytes.subarray(0, 512));
    // Text reports keep their recorded type (markdown, html); binary types are the bytes'.
    const textReport =
      sniffed.startsWith("text/plain") &&
      (artifact.contentType === "text/markdown" || artifact.contentType === "text/html");
    res.writeHead(200, {
      "content-type": textReport ? `${artifact.contentType}; charset=utf-8` : sniffed,
      "content-length": String(read),
      "x-content-type-options": "nosniff",
      "content-security-policy":
        "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox",
      "cache-control": "no-store",
    });
    res.end(bytes.subarray(0, read));
  } finally {
    fs.closeSync(fd);
  }
}
