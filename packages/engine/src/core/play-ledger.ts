import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  PlayApprovalRequest,
  PlayArtifact,
  PlayEvent,
  PlayEventType,
  PlayEvidenceExport,
  PlayGrant,
  PlayGrantError,
  PlayGrantKind,
  PlayJob,
  PlayJobEvidence,
  PlayJobState,
  PlayObjective,
  PlayObjectiveState,
  PlayObjectiveView,
  PlayPlan,
  PlayPlanJob,
  PlayProposal,
} from "@prestyj/protocol";
import {
  canonicalHash,
  checkGrant,
  grantMacValid,
  playActionHash,
  playId,
  sha256Hex,
  writeFileAtomicSync,
} from "./play-ledger-grants.js";

/**
 * The Play service's durable ledger (`~/.ezcoder/play/ledger/`): objectives,
 * jobs, approval requests, artifacts, consumed grant nonces and a gapless
 * event log. Single writer (the lease holder). Every change is one
 * transaction: a line appended (and fsynced) to `journal.jsonl` carrying the
 * full new records; `snapshot.json` is rewritten atomically every so often
 * and the journal truncated. Replay = snapshot + journal entries after it; a
 * torn last line (crash mid-append) is dropped. See ARCHITECTURE §3.
 */

export interface PlayLedgerLimits {
  globalConcurrency: number;
  perObjectiveConcurrency: number;
  maxJobsPerObjective: number;
  maxAttemptsPerJob: number;
  maxJobWallMs: number;
  /** Objective-job approvals wait this long before they expire (= denial). */
  approvalTtlMs: number;
  /** Events kept for `events(after)` replay. */
  eventsRetained: number;
  /** Journal entries before a snapshot is written. */
  compactEvery: number;
}

export const DEFAULT_PLAY_LIMITS: PlayLedgerLimits = {
  globalConcurrency: 3,
  perObjectiveConcurrency: 3,
  maxJobsPerObjective: 12,
  maxAttemptsPerJob: 2,
  maxJobWallMs: 6 * 60 * 60_000,
  approvalTtlMs: 24 * 60 * 60_000,
  eventsRetained: 10_000,
  compactEvery: 200,
};

export type PlayLedgerErrorCode =
  "not_found" | "invalid" | "invalid_transition" | "budget" | "corrupt";

export class PlayLedgerError extends Error {
  constructor(
    readonly code: PlayLedgerErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "PlayLedgerError";
  }
}

export type GrantOutcome<T> =
  { ok: true; value: T } | { ok: false; error: PlayGrantError; detail: string };

const OBJECTIVE_MOVES: Record<PlayObjectiveState, readonly PlayObjectiveState[]> = {
  planning: ["awaiting_approval", "failed", "cancelled"],
  awaiting_approval: ["planning", "awaiting_approval", "authorized", "failed", "cancelled"],
  authorized: ["running", "blocked", "completed", "failed", "cancelled", "interrupted"],
  running: ["blocked", "completed", "failed", "cancelled", "interrupted"],
  blocked: ["running", "completed", "failed", "cancelled", "interrupted"],
  interrupted: ["running", "cancelled"],
  failed: ["running", "cancelled"],
  completed: ["verified", "failed"],
  verified: [],
  cancelled: [],
};

const JOB_MOVES: Record<PlayJobState, readonly PlayJobState[]> = {
  planned: ["queued", "cancelled"],
  queued: ["running", "cancelled"],
  running: ["blocked", "completed", "failed", "cancelled", "interrupted"],
  blocked: ["running", "failed", "cancelled", "interrupted"],
  interrupted: ["queued", "cancelled"],
  failed: ["queued"],
  completed: ["failed"],
  cancelled: [],
};

export function canMoveObjective(from: PlayObjectiveState, to: PlayObjectiveState): boolean {
  return OBJECTIVE_MOVES[from].includes(to);
}

export function canMoveJob(from: PlayJobState, to: PlayJobState): boolean {
  return JOB_MOVES[from].includes(to);
}

const LIVE_JOB: readonly PlayJobState[] = ["running", "blocked"];
const ENDED_OBJECTIVE: readonly PlayObjectiveState[] = ["cancelled", "verified"];

interface Snapshot {
  schemaVersion: 1;
  n: number;
  seq: number;
  objectives: PlayObjective[];
  jobs: PlayJob[];
  approvals: PlayApprovalRequest[];
  artifacts: PlayArtifact[];
  nonces: [string, number][];
  events: PlayEvent[];
}

interface JournalEntry {
  n: number;
  seq: number;
  objectives?: PlayObjective[];
  jobs?: PlayJob[];
  approvals?: PlayApprovalRequest[];
  artifacts?: PlayArtifact[];
  nonces?: [string, number][];
  events?: PlayEvent[];
}

type Undo = () => void;

/** One open transaction: what changed (for the journal) and how to undo it. */
class Tx {
  readonly objectives = new Map<string, PlayObjective>();
  readonly jobs = new Map<string, PlayJob>();
  readonly approvals = new Map<string, PlayApprovalRequest>();
  readonly artifacts = new Map<string, PlayArtifact>();
  readonly nonces: [string, number][] = [];
  readonly events: PlayEvent[] = [];
  readonly undo: Undo[] = [];
}

export interface PlayLedgerOptions {
  /** `~/.ezcoder/play` (the ledger lives in `<playDir>/ledger`). */
  playDir: string;
  limits?: Partial<PlayLedgerLimits>;
  now?: () => Date;
}

export interface NewApproval {
  kind: PlayApprovalRequest["kind"];
  objectiveId?: string;
  jobId?: string;
  channelId: string;
  sessionId: string;
  askId: string;
  project: string;
  riskClass?: string;
  action: { summary: string; detail: string };
  why: string;
  consequence: string;
  blocksDelivery: boolean;
  options?: string[];
  addProjects?: string[];
  ttlMs?: number;
}

export interface ApprovalAnswer {
  approval: PlayApprovalRequest;
  decision: "approve" | "deny";
  answer?: string;
}

export interface ControlResult {
  objective: PlayObjective;
  /** Jobs whose live session must be aborted now. */
  abort: string[];
}

const HEX16 = /^[0-9a-f]{16}$/;

function clone<T>(v: T): T {
  return structuredClone(v);
}

/** Throws a PlayLedgerError("invalid") unless `p` is an executable v1 proposal. */
export function validateProposal(p: unknown): PlayProposal {
  const bad = (msg: string): never => {
    throw new PlayLedgerError("invalid", `Invalid proposal: ${msg}`);
  };
  if (!p || typeof p !== "object") bad("not an object");
  const o = p as PlayProposal;
  if (o.schema !== "dave.objective-proposal/v1") bad("schema must be dave.objective-proposal/v1");
  if (typeof o.proposalId !== "string" || !HEX16.test(o.proposalId))
    bad("proposalId must be 16 hex");
  if (typeof o.revision !== "string" || !HEX16.test(o.revision)) bad("revision must be 16 hex");
  if (o.idempotencyKey !== `dave:${o.proposalId}:${o.revision}`)
    bad("idempotencyKey must be dave:<proposalId>:<revision>");
  if (o.executable !== true)
    bad(`not executable${o.nonExecutableReason ? ` (${o.nonExecutableReason})` : ""}`);
  if (typeof o.title !== "string" || !o.title.trim() || o.title.length > 200)
    bad("title must be 1–200 chars");
  if (typeof o.outcome !== "string" || o.outcome.length > 1000) bad("outcome must be ≤ 1000 chars");
  if (typeof o.context !== "string" || o.context.length > 6000) bad("context must be ≤ 6000 chars");
  if (!Array.isArray(o.targets) || o.targets.length === 0 || o.targets.length > 20)
    bad("needs 1–20 targets");
  for (const t of o.targets) {
    if (!t || typeof t.path !== "string" || !path.isAbsolute(t.path))
      bad("target paths must be absolute");
  }
  for (const key of [
    "definitionOfDone",
    "dependencies",
    "uncertainties",
    "humanOnly",
    "targetItemIds",
  ] as const) {
    if (!Array.isArray(o[key]) || o[key].some((s) => typeof s !== "string"))
      bad(`${key} must be a string array`);
  }
  if (!Array.isArray(o.acceptanceCriteria)) bad("acceptanceCriteria must be an array");
  const ids = new Set<string>();
  for (const c of o.acceptanceCriteria) {
    if (!c || typeof c.id !== "string" || typeof c.text !== "string" || ids.has(c.id))
      bad("acceptance criteria need unique ids");
    ids.add(c.id);
  }
  const k = o.constraints;
  if (
    !k ||
    k.noDeploy !== true ||
    k.noMerge !== true ||
    k.noPush !== true ||
    k.noDependencyChanges !== true ||
    k.noExternalComms !== true ||
    k.noCredentialChanges !== true ||
    !Array.isArray(k.extra)
  ) {
    bad("constraints must keep every no* flag true");
  }
  if (!Array.isArray(o.sourceRefs)) bad("sourceRefs must be an array");
  return o;
}

/** The plan hash: sha256 of the plan's canonical JSON. */
export function planHashOf(plan: PlayPlan): string {
  return canonicalHash(plan);
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  const x = new Set(a);
  const y = new Set(b);
  return x.size === y.size && [...x].every((v) => y.has(v));
}

function strings(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((s) => typeof s === "string");
}

/** Completion is reviewable, not human verification. Claims can veto it, never establish it. */
export function completionProblem(j: PlayJob): string | null {
  const e = j.evidence;
  if (!e?.reported) return "Missing report_evidence";
  if (!e.headCommit || !j.branch || !j.worktree) return "Missing job version or worktree";
  if (e.blockers.length) return "Unresolved evidence blockers";
  if (
    e.criteria.some((c) => c.status !== "claimed_pass") ||
    j.criteria.some((id) => !e.criteria.some((c) => c.id === id))
  )
    return "Missing, unknown or failing criterion";
  if (e.checks.some((c) => c.exitCode !== 0)) return "Failed or inconclusive check";
  const observed = e.checks.filter((c) => c.observed === true);
  if (!observed.length) return "No passing runtime check for this commit";
  if (
    e.checks.some(
      (c) => !c.observed && (!c.command || !observed.some((o) => o.command === c.command)),
    )
  )
    return "Reported check not observed on this commit";
  return null;
}

export class PlayLedger {
  readonly playDir: string;
  readonly dir: string;
  readonly limits: PlayLedgerLimits;
  private readonly baseConcurrency: { global: number; perObjective: number };
  private readonly now: () => Date;
  private readonly objectivesById = new Map<string, PlayObjective>();
  private readonly jobsById = new Map<string, PlayJob>();
  private readonly approvalsById = new Map<string, PlayApprovalRequest>();
  private readonly artifactsById = new Map<string, PlayArtifact>();
  private readonly nonces = new Map<string, number>();
  private eventLog: PlayEvent[] = [];
  private seq = 0;
  private n = 0;
  private sinceSnapshot = 0;
  private tx: Tx | null = null;
  private readonly listeners = new Set<(e: PlayEvent) => void>();

  private constructor(opts: PlayLedgerOptions) {
    this.playDir = opts.playDir;
    this.dir = path.join(opts.playDir, "ledger");
    this.limits = { ...DEFAULT_PLAY_LIMITS, ...opts.limits };
    this.baseConcurrency = {
      global: this.limits.globalConcurrency,
      perObjective: this.limits.perObjectiveConcurrency,
    };
    this.now = opts.now ?? (() => new Date());
  }

  /** Open (and replay) the ledger. The caller must hold the Play lease. */
  static open(opts: PlayLedgerOptions): PlayLedger {
    const ledger = new PlayLedger(opts);
    ledger.load();
    return ledger;
  }

  get journalFile(): string {
    return path.join(this.dir, "journal.jsonl");
  }

  get snapshotFile(): string {
    return path.join(this.dir, "snapshot.json");
  }

  // ── persistence ────────────────────────────────────────────────────────

  private load(): void {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    let snap: Snapshot | null = null;
    try {
      snap = JSON.parse(fs.readFileSync(this.snapshotFile, "utf8")) as Snapshot;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        throw new PlayLedgerError(
          "corrupt",
          `Play ledger snapshot unreadable: ${(err as Error).message}`,
        );
      }
    }
    if (snap) {
      if (snap.schemaVersion !== 1) {
        throw new PlayLedgerError(
          "corrupt",
          `Play ledger snapshot schema ${String(snap.schemaVersion)} is newer than this build`,
        );
      }
      this.n = snap.n;
      this.seq = snap.seq;
      for (const o of snap.objectives) this.objectivesById.set(o.objectiveId, o);
      for (const j of snap.jobs) this.jobsById.set(j.jobId, j);
      for (const a of snap.approvals) this.approvalsById.set(a.approvalId, a);
      for (const a of snap.artifacts) this.artifactsById.set(a.id, a);
      for (const [nonce, exp] of snap.nonces) this.nonces.set(nonce, exp);
      this.eventLog = snap.events;
    }
    let raw = "";
    try {
      raw = fs.readFileSync(this.journalFile, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
    let good = 0;
    let offset = 0;
    const lines = raw.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i] ?? "";
      const end = offset + Buffer.byteLength(line) + (i < lines.length - 1 ? 1 : 0);
      if (line.trim()) {
        let entry: JournalEntry | null;
        try {
          entry = JSON.parse(line) as JournalEntry;
        } catch {
          entry = null;
        }
        const complete = i < lines.length - 1; // a line without its newline was torn
        if (!entry || !complete) {
          const rest = lines.slice(i + 1).some((l) => l.trim());
          if (rest)
            throw new PlayLedgerError("corrupt", `Play ledger journal corrupt at line ${i + 1}`);
          break; // torn tail: dropped below
        }
        if (entry.n > this.n) {
          if (entry.n !== this.n + 1) {
            throw new PlayLedgerError("corrupt", `Play ledger journal gap: ${this.n} → ${entry.n}`);
          }
          this.apply(entry);
          this.sinceSnapshot++;
        }
      }
      offset = end;
      good = offset;
    }
    if (good < Buffer.byteLength(raw)) fs.truncateSync(this.journalFile, good);
  }

  private apply(e: JournalEntry): void {
    this.n = e.n;
    this.seq = Math.max(this.seq, e.seq);
    for (const o of e.objectives ?? []) this.objectivesById.set(o.objectiveId, o);
    for (const j of e.jobs ?? []) this.jobsById.set(j.jobId, j);
    for (const a of e.approvals ?? []) this.approvalsById.set(a.approvalId, a);
    for (const a of e.artifacts ?? []) this.artifactsById.set(a.id, a);
    for (const [nonce, exp] of e.nonces ?? []) this.nonces.set(nonce, exp);
    if (e.events?.length) this.pushEvents(e.events);
  }

  private pushEvents(events: PlayEvent[]): void {
    this.eventLog.push(...events);
    const over = this.eventLog.length - this.limits.eventsRetained;
    if (over > 0) this.eventLog.splice(0, over);
  }

  private append(entry: JournalEntry): void {
    const fd = fs.openSync(this.journalFile, "a", 0o600);
    try {
      fs.writeSync(fd, `${JSON.stringify(entry)}\n`);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  }

  /** Write the snapshot atomically and empty the journal. */
  compact(): void {
    const nowMs = this.now().getTime();
    for (const [nonce, exp] of this.nonces) if (exp < nowMs) this.nonces.delete(nonce);
    const snap: Snapshot = {
      schemaVersion: 1,
      n: this.n,
      seq: this.seq,
      objectives: [...this.objectivesById.values()],
      jobs: [...this.jobsById.values()],
      approvals: [...this.approvalsById.values()],
      artifacts: [...this.artifactsById.values()],
      nonces: [...this.nonces.entries()],
      events: this.eventLog,
    };
    writeFileAtomicSync(this.snapshotFile, JSON.stringify(snap));
    // Entries ≤ snap.n are skipped on replay, so a crash before this is harmless.
    fs.writeFileSync(this.journalFile, "", { mode: 0o600 });
    this.sinceSnapshot = 0;
  }

  /** Run `fn` as one durable transaction; any throw leaves nothing changed. */
  private transact<T>(fn: () => T): T {
    if (this.tx) return fn();
    const tx = new Tx();
    this.tx = tx;
    const seqBefore = this.seq;
    let result: T;
    try {
      result = fn();
      const empty =
        !tx.objectives.size &&
        !tx.jobs.size &&
        !tx.approvals.size &&
        !tx.artifacts.size &&
        !tx.nonces.length &&
        !tx.events.length;
      if (!empty) {
        const entry: JournalEntry = { n: this.n + 1, seq: this.seq };
        if (tx.objectives.size) entry.objectives = [...tx.objectives.values()];
        if (tx.jobs.size) entry.jobs = [...tx.jobs.values()];
        if (tx.approvals.size) entry.approvals = [...tx.approvals.values()];
        if (tx.artifacts.size) entry.artifacts = [...tx.artifacts.values()];
        if (tx.nonces.length) entry.nonces = tx.nonces;
        if (tx.events.length) entry.events = tx.events;
        this.append(entry);
        this.n = entry.n;
        this.pushEvents(tx.events);
        this.sinceSnapshot++;
      }
    } catch (err) {
      for (const undo of tx.undo.reverse()) undo();
      this.seq = seqBefore;
      this.tx = null;
      throw err;
    }
    this.tx = null;
    if (this.sinceSnapshot >= this.limits.compactEvery) {
      try {
        this.compact();
      } catch {
        // The journal still has everything; try again on the next change.
      }
    }
    for (const e of tx.events) {
      for (const l of this.listeners) {
        try {
          l(clone(e));
        } catch {
          // A listener's failure never affects the ledger.
        }
      }
    }
    return result;
  }

  private put<K, V>(map: Map<K, V>, staged: Map<K, V>, key: K, value: V): void {
    const tx = this.tx;
    if (!tx) throw new Error("Play ledger change outside a transaction");
    const had = map.has(key);
    const prev = map.get(key);
    tx.undo.push(() => {
      if (had) map.set(key, prev as V);
      else map.delete(key);
    });
    map.set(key, value);
    staged.set(key, value);
  }

  private putObjective(o: PlayObjective): void {
    this.put(this.objectivesById, this.tx!.objectives, o.objectiveId, o);
  }

  private putJob(j: PlayJob): void {
    this.put(this.jobsById, this.tx!.jobs, j.jobId, j);
  }

  private putApproval(a: PlayApprovalRequest): void {
    this.put(this.approvalsById, this.tx!.approvals, a.approvalId, a);
  }

  private consumeNonce(nonce: string, expiresAt: number): void {
    const tx = this.tx!;
    tx.undo.push(() => this.nonces.delete(nonce));
    this.nonces.set(nonce, expiresAt);
    tx.nonces.push([nonce, expiresAt]);
  }

  private emit(
    type: PlayEventType,
    summary: string,
    ids: { objectiveId?: string; jobId?: string; approvalId?: string },
    data: Record<string, unknown> = {},
  ): void {
    const tx = this.tx!;
    this.seq += 1;
    tx.events.push({ seq: this.seq, at: this.iso(), type, ...ids, summary, data });
  }

  private iso(): string {
    return this.now().toISOString();
  }

  // ── reads ──────────────────────────────────────────────────────────────

  objective(id: string): PlayObjective | null {
    const o = this.objectivesById.get(id);
    return o ? this.decorate(o) : null;
  }

  objectives(): PlayObjective[] {
    return [...this.objectivesById.values()]
      .map((o) => this.decorate(o))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  findByIdempotencyKey(key: string): PlayObjective | null {
    for (const o of this.objectivesById.values()) {
      if (o.idempotencyKey === key) return this.decorate(o);
    }
    return null;
  }

  job(id: string): PlayJob | null {
    const j = this.jobsById.get(id);
    return j ? clone(j) : null;
  }

  jobsOf(objectiveId: string): PlayJob[] {
    const o = this.objectivesById.get(objectiveId);
    if (!o) return [];
    return o.jobIds
      .map((id) => this.jobsById.get(id))
      .filter((j): j is PlayJob => !!j)
      .map(clone);
  }

  approval(id: string): PlayApprovalRequest | null {
    const a = this.approvalsById.get(id);
    return a ? clone(a) : null;
  }

  approvals(
    filter: { state?: PlayApprovalRequest["state"]; objectiveId?: string } = {},
  ): PlayApprovalRequest[] {
    return [...this.approvalsById.values()]
      .filter(
        (a) =>
          (!filter.state || a.state === filter.state) &&
          (!filter.objectiveId || a.objectiveId === filter.objectiveId),
      )
      .map(clone)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  artifact(id: string): PlayArtifact | null {
    const a = this.artifactsById.get(id);
    return a ? clone(a) : null;
  }

  /** Every artifact, oldest first (optionally one objective's or one job's). */
  artifactList(filter: { objectiveId?: string; jobId?: string } = {}): PlayArtifact[] {
    return [...this.artifactsById.values()]
      .filter(
        (a) =>
          (!filter.objectiveId || a.objectiveId === filter.objectiveId) &&
          (!filter.jobId || a.jobId === filter.jobId),
      )
      .map(clone)
      .sort((a, b) => a.addedAt.localeCompare(b.addedAt));
  }

  artifactsOf(objectiveId: string): PlayArtifact[] {
    return [...this.artifactsById.values()].filter((a) => a.objectiveId === objectiveId).map(clone);
  }

  /** The last event's seq (0 when none). */
  get lastSeq(): number {
    return this.seq;
  }

  /**
   * Events after `after`, oldest first. `truncated` is true when events
   * between `after` and the oldest kept one were dropped (reconcile instead).
   */
  events(after = 0, limit = 500): { events: PlayEvent[]; truncated: boolean; lastSeq: number } {
    const first = this.eventLog[0]?.seq ?? this.seq + 1;
    const events = this.eventLog
      .filter((e) => e.seq > after)
      .slice(0, Math.max(1, limit))
      .map(clone);
    return { events, truncated: after + 1 < first && this.seq > after, lastSeq: this.seq };
  }

  subscribe(listener: (e: PlayEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  nonceConsumed(nonce: string): boolean {
    return this.nonces.has(nonce);
  }

  /** The objective with its jobs, approvals and evidence summary. */
  view(objectiveId: string): PlayObjectiveView | null {
    const o = this.objective(objectiveId);
    if (!o) return null;
    const jobs = this.jobsOf(objectiveId);
    return {
      ...o,
      jobs,
      approvals: this.approvals({ objectiveId }),
      evidence: {
        file: path.join(this.playDir, "evidence", `${objectiveId}.json`),
        jobsCompleted: jobs.filter((j) => j.state === "completed").length,
        jobsTotal: jobs.length,
        artifacts: this.artifactsOf(objectiveId),
      },
    };
  }

  /** Jobs running (or blocked) now, across objectives. */
  liveJobs(): PlayJob[] {
    return [...this.jobsById.values()].filter((j) => LIVE_JOB.includes(j.state)).map(clone);
  }

  /** Live jobs past their wall-time budget (the scheduler fails them). */
  overdueJobs(): PlayJob[] {
    const limit = this.now().getTime() - this.limits.maxJobWallMs;
    return this.liveJobs().filter((j) => j.startedAt !== null && Date.parse(j.startedAt) <= limit);
  }

  // ── grants ─────────────────────────────────────────────────────────────

  /**
   * Verify `raw` as a `kind` grant against `key`, bind its subject with
   * `bind`, and on acceptance run `apply` — all in one transaction with the
   * nonce consumed and an audit event. A grant with a valid MAC has its nonce
   * consumed even when rejected later (it can never be retried).
   */
  private withGrant<T>(
    raw: unknown,
    key: string | null,
    kinds: readonly PlayGrantKind[],
    bind: (g: PlayGrant) => { error: PlayGrantError; detail: string } | null,
    apply: (g: PlayGrant) => T,
    ids: { objectiveId?: string; jobId?: string; approvalId?: string } = {},
  ): GrantOutcome<T> {
    const peekKind = (raw as { kind?: unknown } | null)?.kind;
    const kind = kinds.find((k) => k === peekKind) ?? kinds[0]!;
    const rejected = (
      error: PlayGrantError,
      detail: string,
      consume?: PlayGrant,
    ): GrantOutcome<T> => {
      const g = raw as Partial<PlayGrant> | null;
      this.transact(() => {
        if (consume && !this.nonces.has(consume.nonce))
          this.consumeNonce(consume.nonce, Date.parse(consume.expiresAt));
        this.emit("grant.rejected", `Grant rejected: ${error}`, ids, {
          reason: error,
          detail,
          kind: typeof g?.kind === "string" ? g.kind : null,
          grantId: typeof g?.grantId === "string" ? g.grantId.slice(0, 80) : null,
          via: typeof g?.operator?.via === "string" ? g.operator.via : null,
        });
      });
      return { ok: false, error, detail };
    };
    if (!key) return rejected("bad_mac", "no operator is paired");
    const check = checkGrant(raw, key, kind, this.now());
    if (!check.ok) return rejected(check.error, check.detail);
    const grant = check.grant;
    if (this.nonces.has(grant.nonce)) return rejected("replayed", "nonce already used");
    const bound = bind(grant);
    if (bound) return rejected(bound.error, bound.detail, grant);
    return {
      ok: true,
      value: this.transact(() => {
        this.consumeNonce(grant.nonce, Date.parse(grant.expiresAt));
        this.emit("grant.accepted", `Operator ${grant.kind} grant accepted`, ids, {
          kind: grant.kind,
          grantId: grant.grantId,
          via: grant.operator.via,
          operatorId: grant.operator.id,
        });
        return apply(grant);
      }),
    };
  }

  // ── objectives ─────────────────────────────────────────────────────────

  /**
   * Submit a proposal under a `plan` grant. Idempotent by idempotencyKey: a
   * repeat (same key, MAC-valid grant bound to it) returns the existing
   * objective without consuming anything.
   */
  submit(
    proposalRaw: unknown,
    grant: unknown,
    key: string | null,
  ): GrantOutcome<{ objective: PlayObjective; created: boolean }> {
    const proposal = validateProposal(proposalRaw);
    const bind = (g: PlayGrant): { error: PlayGrantError; detail: string } | null => {
      const s = g.subject;
      if (s.idempotencyKey !== proposal.idempotencyKey)
        return { error: "mismatch", detail: "idempotencyKey differs" };
      if (s.proposalRevision !== proposal.revision)
        return { error: "stale", detail: "proposal revision differs" };
      return null;
    };
    const existing = this.findByIdempotencyKey(proposal.idempotencyKey);
    if (
      existing &&
      key &&
      grantMacValid(grant, key) &&
      (grant as PlayGrant).kind === "plan" &&
      !bind(grant as PlayGrant)
    ) {
      return { ok: true, value: { objective: existing, created: false } };
    }
    return this.withGrant(grant, key, ["plan"], bind, () => {
      const at = this.iso();
      const objective: PlayObjective = {
        objectiveId: playId("po"),
        idempotencyKey: proposal.idempotencyKey,
        source: { system: "dave", proposalId: proposal.proposalId, revision: proposal.revision },
        proposal: clone(proposal),
        state: "planning",
        paused: false,
        channelId: null,
        plan: null,
        planHash: null,
        authorizedProjects: [],
        jobIds: [],
        createdAt: at,
        updatedAt: at,
        authorizedAt: null,
        completedAt: null,
        verifiedBy: null,
        evidenceHash: null,
        error: null,
      };
      this.putObjective(objective);
      this.emit(
        "objective.created",
        `Objective created: ${proposal.title}`,
        { objectiveId: objective.objectiveId },
        {
          proposalId: proposal.proposalId,
          revision: proposal.revision,
          title: proposal.title,
        },
      );
      return { objective: clone(objective), created: true };
    });
  }

  private mustObjective(id: string): PlayObjective {
    const o = this.objectivesById.get(id);
    if (!o) throw new PlayLedgerError("not_found", `No objective ${id}`);
    return o;
  }

  private mustJob(id: string): PlayJob {
    const j = this.jobsById.get(id);
    if (!j) throw new PlayLedgerError("not_found", `No job ${id}`);
    return j;
  }

  private moveObjective(
    o: PlayObjective,
    to: PlayObjectiveState,
    patch: Partial<PlayObjective> = {},
  ): PlayObjective {
    if (o.state !== to && !canMoveObjective(o.state, to)) {
      throw new PlayLedgerError(
        "invalid_transition",
        `Objective ${o.objectiveId}: ${o.state} → ${to} is not allowed`,
      );
    }
    const next: PlayObjective = { ...o, ...patch, state: to, updatedAt: this.iso() };
    this.putObjective(next);
    if (o.state !== to) {
      this.emit(
        "objective.state",
        `Objective ${to.replace("_", " ")}`,
        { objectiveId: o.objectiveId },
        { from: o.state, to },
      );
    }
    return next;
  }

  private moveJob(j: PlayJob, to: PlayJobState, patch: Partial<PlayJob> = {}): PlayJob {
    if (j.state !== to && !canMoveJob(j.state, to)) {
      throw new PlayLedgerError(
        "invalid_transition",
        `Job ${j.jobId}: ${j.state} → ${to} is not allowed`,
      );
    }
    const at = this.iso();
    const next: PlayJob = { ...j, ...patch, state: to, updatedAt: at };
    if (to === "running" && j.state !== "blocked") next.startedAt = at;
    if (["completed", "failed", "cancelled", "interrupted"].includes(to)) next.endedAt = at;
    if (to === "queued") next.endedAt = null;
    this.putJob(next);
    if (j.state !== to) {
      this.emit(
        "job.state",
        `${j.title}: ${to}`,
        { objectiveId: j.objectiveId, jobId: j.jobId },
        {
          from: j.state,
          to,
          project: j.project,
          ...(next.error ? { error: next.error } : {}),
        },
      );
    }
    return next;
  }

  /** Attach the objective's Play channel. */
  setChannel(objectiveId: string, channelId: string): PlayObjective {
    return this.transact(() => {
      const o = this.mustObjective(objectiveId);
      const next = { ...o, channelId, updatedAt: this.iso() };
      this.putObjective(next);
      return clone(next);
    });
  }

  private validatePlan(o: PlayObjective, plan: PlayPlan, allowed: readonly string[]): void {
    const bad = (msg: string): never => {
      throw new PlayLedgerError("invalid", `Invalid plan: ${msg}`);
    };
    if (!plan || !Array.isArray(plan.jobs) || plan.jobs.length === 0) bad("needs at least one job");
    if (plan.jobs.length > this.limits.maxJobsPerObjective) {
      throw new PlayLedgerError(
        "budget",
        `A plan may have at most ${this.limits.maxJobsPerObjective} jobs`,
      );
    }
    if (typeof plan.summary !== "string") bad("summary must be a string");
    const keys = new Set<string>();
    const criteria = new Set(o.proposal.acceptanceCriteria.map((c) => c.id));
    for (const j of plan.jobs) {
      if (
        typeof j.key !== "string" ||
        !/^[a-z0-9][a-z0-9-]{0,39}$/.test(j.key) ||
        keys.has(j.key)
      ) {
        bad(`job keys must be unique slugs (${String(j.key)})`);
      }
      keys.add(j.key);
      if (
        typeof j.title !== "string" ||
        !j.title.trim() ||
        typeof j.text !== "string" ||
        !j.text.trim()
      )
        bad(`${j.key} needs a title and text`);
      if (!allowed.includes(j.project))
        bad(`${j.key}: project ${j.project} is outside the objective's scope`);
      if (!strings(j.dependsOn) || !strings(j.criteria))
        bad(`${j.key}: dependsOn and criteria must be string arrays`);
      for (const c of j.criteria)
        if (!criteria.has(c)) bad(`${j.key}: unknown acceptance criterion ${c}`);
      if (typeof j.parallelSafe !== "boolean") bad(`${j.key}: parallelSafe must be a boolean`);
    }
    for (const j of plan.jobs)
      for (const d of j.dependsOn)
        if (!keys.has(d) || d === j.key) bad(`${j.key}: bad dependency ${d}`);
    // No cycles.
    const byKey = new Map(plan.jobs.map((j) => [j.key, j]));
    const state = new Map<string, 1 | 2>();
    const visit = (k: string): void => {
      if (state.get(k) === 2) return;
      if (state.get(k) === 1) bad(`dependency cycle through ${k}`);
      state.set(k, 1);
      for (const d of byKey.get(k)?.dependsOn ?? []) visit(d);
      state.set(k, 2);
    };
    for (const k of keys) visit(k);
  }

  private newJob(
    o: PlayObjective,
    j: PlayPlanJob,
    state: PlayJobState,
    followUp: boolean,
  ): PlayJob {
    const at = this.iso();
    return {
      jobId: playId("pj"),
      objectiveId: o.objectiveId,
      key: j.key,
      project: j.project,
      title: j.title,
      text: j.text,
      dependsOn: [...j.dependsOn],
      criteria: [...j.criteria],
      parallelSafe: j.parallelSafe,
      state,
      attempts: 0,
      followUp,
      worktree: null,
      branch: null,
      sessionPath: null,
      sessionId: null,
      deniedClasses: [],
      evidence: null,
      error: null,
      createdAt: at,
      updatedAt: at,
      startedAt: null,
      endedAt: null,
    };
  }

  /** The captain's plan: jobs become `planned`, the objective awaits approval. A new plan replaces an unapproved one. */
  setPlan(objectiveId: string, plan: PlayPlan): { objective: PlayObjective; planHash: string } {
    return this.transact(() => {
      const o = this.mustObjective(objectiveId);
      if (o.state !== "planning" && o.state !== "awaiting_approval") {
        throw new PlayLedgerError(
          "invalid_transition",
          `Objective ${objectiveId} is ${o.state}; it can't be re-planned`,
        );
      }
      this.validatePlan(
        o,
        plan,
        o.proposal.targets.map((t) => t.path),
      );
      for (const old of o.jobIds) {
        const j = this.jobsById.get(old);
        if (j && j.state === "planned")
          this.moveJob(j, "cancelled", { error: "replaced by a new plan" });
      }
      const jobs = plan.jobs.map((j) => this.newJob(o, j, "planned", false));
      for (const j of jobs) this.putJob(j);
      const planHash = planHashOf(plan);
      const next = this.moveObjective(o, "awaiting_approval", {
        plan: clone(plan),
        planHash,
        jobIds: jobs.map((j) => j.jobId),
      });
      this.emit(
        "objective.planned",
        `Plan ready: ${plan.jobs.length} job(s)`,
        { objectiveId },
        {
          planHash,
          jobs: plan.jobs.length,
          projects: [...new Set(plan.jobs.map((j) => j.project))],
        },
      );
      return { objective: clone(next), planHash };
    });
  }

  /** Record that planning failed (the captain couldn't produce a plan). */
  failObjective(objectiveId: string, error: string): PlayObjective {
    return this.transact(() =>
      clone(this.moveObjective(this.mustObjective(objectiveId), "failed", { error })),
    );
  }

  /** The `execute` grant: exactly this plan (planHash) and scope; planned jobs are queued. */
  authorize(objectiveId: string, grant: unknown, key: string | null): GrantOutcome<PlayObjective> {
    const o = this.mustObjective(objectiveId);
    return this.withGrant(
      grant,
      key,
      ["execute"],
      (g) => {
        const s = g.subject;
        if (s.objectiveId !== objectiveId)
          return { error: "mismatch", detail: "objectiveId differs" };
        if (o.state !== "awaiting_approval")
          return { error: "not_pending", detail: `objective is ${o.state}` };
        if (s.proposalRevision !== o.source.revision)
          return { error: "stale", detail: "proposal revision differs" };
        if (s.planHash !== o.planHash)
          return { error: "stale", detail: "planHash differs from the current plan" };
        if (!strings(s.projects))
          return { error: "mismatch", detail: "projects must be a string array" };
        const targets = o.proposal.targets.map((t) => t.path);
        const planned = (o.plan?.jobs ?? []).map((j) => j.project);
        if (!s.projects.every((p) => targets.includes(p)))
          return { error: "mismatch", detail: "projects outside the proposal's targets" };
        if (!planned.every((p) => (s.projects as string[]).includes(p))) {
          return { error: "mismatch", detail: "the plan uses projects the grant doesn't cover" };
        }
        return null;
      },
      (g) => {
        for (const j of this.jobsOf(objectiveId))
          if (j.state === "planned") this.moveJob(j, "queued");
        const next = this.moveObjective(this.mustObjective(objectiveId), "authorized", {
          authorizedProjects: [...new Set(g.subject.projects as string[])],
          authorizedAt: this.iso(),
        });
        this.emit(
          "objective.authorized",
          "Operator authorized the plan",
          { objectiveId },
          {
            planHash: o.planHash,
            projects: next.authorizedProjects,
            via: g.operator.via,
          },
        );
        return clone(next);
      },
      { objectiveId },
    );
  }

  // ── scheduling ─────────────────────────────────────────────────────────

  private depsState(j: PlayJob): "ready" | "waiting" | "never" {
    const siblings = this.jobsOf(j.objectiveId);
    const byKey = new Map(siblings.map((s) => [s.key, s]));
    const seen = new Set<string>();
    let result: "ready" | "waiting" | "never" = "ready";
    const walk = (job: PlayJob): void => {
      for (const key of job.dependsOn) {
        const dep = byKey.get(key);
        if (!dep || seen.has(key)) continue;
        seen.add(key);
        if (dep.state === "completed") continue;
        if (["queued", "running", "blocked"].includes(dep.state)) {
          if (result === "ready") result = "waiting";
          walk(dep);
        } else {
          result = "never";
        }
      }
    };
    walk(j);
    return result;
  }

  /** Why `j` can't be claimed now, or null when it can. */
  private blockedReason(j: PlayJob, live: PlayJob[]): string | null {
    const o = this.objectivesById.get(j.objectiveId);
    if (!o || o.paused || !["authorized", "running", "blocked", "interrupted"].includes(o.state))
      return "objective not runnable";
    if (!o.authorizedProjects.includes(j.project)) return "project not authorized";
    if (j.state !== "queued") return "not queued";
    if (j.attempts >= this.limits.maxAttemptsPerJob) return "attempts exhausted";
    if (this.depsState(j) !== "ready") return "dependencies";
    // Parked coders still reserve their repository, but aren't executing work.
    const active = live.filter((l) => l.state === "running");
    if (active.length >= this.limits.globalConcurrency) return "global concurrency";
    if (
      active.filter((l) => l.objectiveId === j.objectiveId).length >=
      this.limits.perObjectiveConcurrency
    )
      return "objective concurrency";
    const sameRepo = live.filter((l) => l.project === j.project);
    if (sameRepo.length && !(j.parallelSafe && sameRepo.every((l) => l.parallelSafe)))
      return "repository busy";
    return null;
  }

  /**
   * Extra jobs that may run at once because Fleet machines have free slots for them
   * (the scheduler sets it; 0 = this computer's limits only). Added to the configured
   * global and per-objective concurrency.
   */
  setFleetSlots(extra: number): void {
    const n = Math.max(0, Math.floor(extra));
    const limits = this.limits as { globalConcurrency: number; perObjectiveConcurrency: number };
    limits.globalConcurrency = this.baseConcurrency.global + n;
    limits.perObjectiveConcurrency = this.baseConcurrency.perObjective + n;
  }

  /** Atomically claim the next runnable job (scheduler only, under the lease): it becomes `running`. */
  claimNext(draining: ReadonlySet<string> = new Set()): PlayJob | null {
    return this.transact(() => {
      const live = [...this.jobsById.values()].filter(
        (j) => LIVE_JOB.includes(j.state) || draining.has(j.jobId),
      );
      for (const o of this.objectives()) {
        for (const id of o.jobIds) {
          const j = this.jobsById.get(id);
          if (!j || draining.has(id) || this.blockedReason(j, live)) continue;
          const next = this.moveJob(j, "running", {
            attempts: j.attempts + 1,
            error: null,
            sessionId: null,
            sessionPath: null,
            machine: null,
            // A retry must establish its own proof, never inherit a green run.
            evidence: null,
          });
          const cur = this.mustObjective(o.objectiveId);
          if (cur.state === "authorized" || cur.state === "blocked" || cur.state === "interrupted")
            this.moveObjective(cur, "running", { error: null });
          return clone(next);
        }
      }
      return null;
    });
  }

  /** Where a claimed job runs (worktree, branch, session). */
  attachJob(
    jobId: string,
    patch: Pick<Partial<PlayJob>, "worktree" | "branch" | "sessionPath" | "sessionId" | "machine">,
  ): PlayJob {
    return this.transact(() => {
      const j = this.mustJob(jobId);
      if (!LIVE_JOB.includes(j.state))
        throw new PlayLedgerError("invalid_transition", "Job no longer live");
      const next = { ...j, ...patch, updatedAt: this.iso() };
      this.putJob(next);
      return clone(next);
    });
  }

  /** End a live job: completed, failed, cancelled or interrupted. */
  finishJob(
    jobId: string,
    to: "completed" | "failed" | "cancelled" | "interrupted",
    error?: string,
    evidence?: PlayJobEvidence,
  ): PlayJob {
    return this.transact(() => {
      // Persist proof and terminal transition in one journal record. A crash
      // cannot strand a finished job between publishing evidence and settling.
      const j = evidence ? this.setEvidence(jobId, evidence) : this.mustJob(jobId);
      if (!LIVE_JOB.includes(j.state))
        throw new PlayLedgerError("invalid_transition", `Job ${jobId} is ${j.state}, not live`);
      if (to === "completed") {
        const problem = j.state === "blocked" ? "Still waiting for approval" : completionProblem(j);
        if (problem) {
          to = "failed";
          error = problem;
        }
      }
      for (const a of this.approvalsById.values()) {
        if (a.jobId === jobId && a.state === "pending") this.closeApproval(a, "cancelled");
      }
      const next = this.moveJob(this.mustJob(jobId), to, {
        error: error ?? null,
        ...(to === "interrupted" ? { attempts: Math.max(0, j.attempts - 1) } : {}),
      });
      this.settle(j.objectiveId);
      return clone(next);
    });
  }

  /** Withdraw a stale review candidate, preserving its original evidence and unrelated jobs. */
  invalidateProof(job: PlayJob, reason: string): void {
    this.transact(() => {
      const current = this.mustJob(job.jobId);
      const o = this.mustObjective(job.objectiveId);
      if (
        current.state !== "completed" ||
        ENDED_OBJECTIVE.includes(o.state) ||
        current.attempts !== job.attempts ||
        current.evidence?.headCommit !== job.evidence?.headCommit
      )
        return;
      this.moveJob(current, "failed", {
        error: reason,
        evidence: current.evidence && {
          ...current.evidence,
          blockers: [...current.evidence.blockers, reason],
        },
      });
      if (o.state === "completed")
        this.moveObjective(o, "failed", { completedAt: null, error: reason });
      else this.settle(o.objectiveId);
    });
  }

  /** The job's evidence (observed + claimed); the objective's evidenceHash follows. */
  setEvidence(jobId: string, evidence: PlayJobEvidence): PlayJob {
    return this.transact(() => {
      const j = this.mustJob(jobId);
      if (!LIVE_JOB.includes(j.state))
        throw new PlayLedgerError("invalid_transition", "Job no longer live");
      const next = { ...j, evidence: clone(evidence), updatedAt: this.iso() };
      this.putJob(next);
      const o = this.mustObjective(j.objectiveId);
      this.putObjective({ ...o, updatedAt: this.iso() });
      this.emit(
        "job.evidence",
        `${j.title}: evidence recorded`,
        { objectiveId: j.objectiveId, jobId },
        {
          commits: evidence.commits.length,
          changedFiles: evidence.changedFiles.length,
          checks: evidence.checks.length,
          reported: evidence.reported,
        },
      );
      return clone(next);
    });
  }

  /**
   * The `play.evidence/v1` export DAVE reads (`play/evidence/<objectiveId>.json`).
   * Deterministic: `updatedAt` is the newest job change, so the same records
   * always give the same document (and the same evidenceHash).
   */
  evidenceExport(objectiveId: string): PlayEvidenceExport | null {
    const o = this.objectivesById.get(objectiveId);
    if (!o) return null;
    const jobs = this.jobsOf(objectiveId).filter((j) => j.state !== "cancelled" || j.evidence);
    const updatedAt = jobs.reduce((max, j) => (j.updatedAt > max ? j.updatedAt : max), o.createdAt);
    const out: PlayEvidenceExport = {
      schema: "play.evidence/v1",
      objectiveId,
      source: { ...o.source },
      state: o.state,
      updatedAt,
      jobs: jobs.map((j) => ({
        jobId: j.jobId,
        project: j.project,
        state: j.state,
        worktree: j.worktree,
        branch: j.branch,
        baseCommit: j.evidence?.baseCommit ?? null,
        headCommit: j.evidence?.headCommit ?? null,
        commits: (j.evidence?.commits ?? []).map((c) => ({ sha: c.sha, subject: c.subject })),
        changedFiles: [...(j.evidence?.changedFiles ?? [])],
        checks: (j.evidence?.checks ?? []).map((c) => ({
          name: c.name,
          exitCode: c.exitCode,
          observed: c.observed,
        })),
        criteria: (j.evidence?.criteria ?? []).map((c) => ({ ...c })),
        risks: [...(j.evidence?.risks ?? [])],
        blockers: [...(j.evidence?.blockers ?? [])],
        artifacts: this.artifactsOf(objectiveId)
          .filter((a) => a.jobId === j.jobId)
          .sort((a, b) => a.addedAt.localeCompare(b.addedAt))
          .map((a) => ({
            id: a.id,
            kind: a.kind,
            name: a.name,
            contentType: a.contentType,
            bytes: a.bytes,
            ...(a.caption ? { caption: a.caption } : {}),
            ...(a.criterionId ? { criterionId: a.criterionId } : {}),
            ...(a.url ? { url: a.url } : {}),
          })),
      })),
    };
    if (o.verifiedBy) out.verifiedBy = { ...o.verifiedBy };
    return out;
  }

  /** sha256 of the canonical JSON of the evidence export; what a verify grant binds. */
  evidenceHashOf(objectiveId: string): string {
    return canonicalHash(this.evidenceExport(objectiveId));
  }

  /** The record as the API returns it: `evidenceHash` set once any job has evidence. */
  private decorate(o: PlayObjective): PlayObjective {
    const out = clone(o);
    const hasEvidence = o.jobIds.some((id) => this.jobsById.get(id)?.evidence);
    out.evidenceHash = hasEvidence ? this.evidenceHashOf(o.objectiveId) : null;
    return out;
  }

  /**
   * A `control` grant to message a captain: subject `{channelId, action:"message",
   * textHash}` with textHash = sha256 hex of the exact text. Consumes the nonce.
   */
  authorizeMessage(
    channelId: string,
    text: string,
    grant: unknown,
    key: string | null,
  ): GrantOutcome<{ channelId: string; via: string }> {
    return this.withGrant(
      grant,
      key,
      ["control"],
      (g) => {
        const s = g.subject;
        if (s.action !== "message") return { error: "mismatch", detail: "action must be message" };
        if (s.channelId !== channelId) return { error: "mismatch", detail: "channelId differs" };
        if (s.textHash !== sha256Hex(text))
          return { error: "mismatch", detail: "textHash differs" };
        return null;
      },
      (g) => ({ channelId, via: g.operator.via }),
    );
  }

  /**
   * A `control` grant to answer a plain Play question (requests tray): subject
   * `{channelId, action:"answer", requestHash}`, requestHash = sha256 of the
   * canonical JSON of `{requestId, answers}`. Consumes the nonce.
   */
  authorizeRequestAnswer(
    channelId: string,
    requestId: string,
    answers: Record<string, string | string[]>,
    grant: unknown,
    key: string | null,
  ): GrantOutcome<{ channelId: string; via: string }> {
    return this.withGrant(
      grant,
      key,
      ["control"],
      (g) => {
        const s = g.subject;
        if (s.action !== "answer") return { error: "mismatch", detail: "action must be answer" };
        if (s.channelId !== channelId) return { error: "mismatch", detail: "channelId differs" };
        if (s.requestHash !== canonicalHash({ requestId, answers }))
          return { error: "mismatch", detail: "requestHash differs" };
        return null;
      },
      (g) => ({ channelId, via: g.operator.via }),
    );
  }

  /** Record a Play question's lifecycle (opened, answered, closed) as an event for Pew. */
  noteRequest(
    type: "request.opened" | "request.answered" | "request.closed",
    summary: string,
    data: Record<string, unknown>,
  ): void {
    this.transact(() => this.emit(type, summary, {}, data));
  }

  /** A follow-up job the captain starts during execution: authorized projects and budget only. */
  addFollowUpJob(objectiveId: string, plan: PlayPlanJob): PlayJob {
    return this.transact(() => {
      const o = this.mustObjective(objectiveId);
      if (o.paused || !["authorized", "running", "blocked"].includes(o.state)) {
        throw new PlayLedgerError(
          "invalid_transition",
          `Objective ${objectiveId} is ${o.paused ? "paused" : o.state}`,
        );
      }
      if (!o.authorizedProjects.includes(plan.project)) {
        throw new PlayLedgerError(
          "invalid",
          `${plan.project} isn't authorized for this objective: request a scope change`,
        );
      }
      if (o.jobIds.length >= this.limits.maxJobsPerObjective) {
        throw new PlayLedgerError(
          "budget",
          `This objective already has ${this.limits.maxJobsPerObjective} jobs`,
        );
      }
      const siblings = this.jobsOf(objectiveId);
      if (siblings.some((s) => s.key === plan.key && s.state !== "cancelled")) {
        throw new PlayLedgerError("invalid", `A job with key ${plan.key} already exists`);
      }
      const keys = new Set(siblings.map((s) => s.key));
      for (const d of plan.dependsOn)
        if (!keys.has(d)) throw new PlayLedgerError("invalid", `Unknown dependency ${d}`);
      if (
        typeof plan.title !== "string" ||
        !plan.title.trim() ||
        typeof plan.text !== "string" ||
        !plan.text.trim()
      ) {
        throw new PlayLedgerError("invalid", "A job needs a title and text");
      }
      const job = this.newJob(
        o,
        { ...plan, criteria: plan.criteria ?? [], parallelSafe: !!plan.parallelSafe },
        "queued",
        true,
      );
      this.putJob(job);
      this.putObjective({
        ...this.mustObjective(objectiveId),
        jobIds: [...o.jobIds, job.jobId],
        updatedAt: this.iso(),
      });
      this.emit(
        "job.state",
        `${job.title}: queued (follow-up)`,
        { objectiveId, jobId: job.jobId },
        {
          from: null,
          to: "queued",
          project: job.project,
          followUp: true,
        },
      );
      return clone(job);
    });
  }

  /** Recompute the objective's state from its jobs. */
  private settle(objectiveId: string): void {
    const o = this.mustObjective(objectiveId);
    if (!["authorized", "running", "blocked", "interrupted", "failed"].includes(o.state)) return;
    const jobs = this.jobsOf(objectiveId).filter(
      (j) => j.state !== "cancelled" || !j.error?.startsWith("replaced"),
    );
    let to: PlayObjectiveState = o.state;
    if (jobs.some((j) => j.state === "running")) to = "running";
    else if (jobs.some((j) => j.state === "blocked")) to = "blocked";
    else if (jobs.length && jobs.every((j) => j.state === "completed")) {
      to = "completed";
    } else if (o.paused) to = o.state;
    else if (jobs.some((j) => j.state === "queued" && this.depsState(j) !== "never")) {
      to =
        o.state === "authorized"
          ? "authorized"
          : o.state === "interrupted" || o.state === "failed"
            ? o.state
            : "running";
    } else if (jobs.some((j) => j.state === "interrupted")) to = "interrupted";
    else if (
      jobs.some((j) => j.state === "failed" || j.state === "queued" || j.state === "cancelled")
    )
      to = "failed";
    if (to === o.state) return;
    this.moveObjective(o, to, to === "completed" ? { completedAt: this.iso() } : {});
  }

  // ── approvals ──────────────────────────────────────────────────────────

  /**
   * A risky step, question or scope request. Its job blocks until it's
   * answered or expires. A risk class the operator already denied in this
   * job is denied at once (`autoDenied`).
   */
  requestApproval(input: NewApproval): { approval: PlayApprovalRequest; autoDenied: boolean } {
    return this.transact(() => {
      const at = this.now();
      const job = input.jobId ? this.mustJob(input.jobId) : null;
      if (
        job &&
        (!LIVE_JOB.includes(job.state) ||
          job.project !== input.project ||
          (job.sessionId && job.sessionId !== input.sessionId))
      ) {
        throw new PlayLedgerError("invalid_transition", "Approval is not for the current job run");
      }
      if (job && input.objectiveId && job.objectiveId !== input.objectiveId) {
        throw new PlayLedgerError("invalid", "jobId belongs to another objective");
      }
      const objectiveId = input.objectiveId ?? job?.objectiveId;
      if (objectiveId) this.mustObjective(objectiveId);
      const approval: PlayApprovalRequest = {
        approvalId: playId("pa"),
        kind: input.kind,
        ...(objectiveId ? { objectiveId } : {}),
        ...(input.jobId ? { jobId: input.jobId } : {}),
        channelId: input.channelId,
        sessionId: input.sessionId,
        askId: input.askId,
        project: input.project,
        ...(input.riskClass ? { riskClass: input.riskClass } : {}),
        action: { summary: input.action.summary, detail: input.action.detail },
        why: input.why,
        consequence: input.consequence,
        blocksDelivery: input.blocksDelivery,
        actionHash: playActionHash(input.kind, input.sessionId, input.action.detail),
        ...(input.options ? { options: [...input.options] } : {}),
        ...(input.addProjects ? { addProjects: [...input.addProjects] } : {}),
        state: "pending",
        createdAt: at.toISOString(),
        expiresAt: new Date(
          at.getTime() + (input.ttlMs ?? this.limits.approvalTtlMs),
        ).toISOString(),
      };
      const ids = { objectiveId, jobId: input.jobId, approvalId: approval.approvalId };
      if (job && input.riskClass && this.riskHold(job, input.riskClass)) {
        const denied: PlayApprovalRequest = {
          ...approval,
          state: "denied",
          answeredAt: approval.createdAt,
          answeredVia: "auto",
        };
        this.putApproval(denied);
        this.emit(
          "approval.answered",
          `Blocked ${input.riskClass}: prior denial or unresolved action in this project`,
          ids,
          {
            decision: "deny",
            via: "auto",
            riskClass: input.riskClass,
          },
        );
        return { approval: clone(denied), autoDenied: true };
      }
      this.putApproval(approval);
      this.emit("approval.requested", input.action.summary, ids, {
        kind: input.kind,
        project: input.project,
        riskClass: input.riskClass ?? null,
        blocksDelivery: input.blocksDelivery,
        expiresAt: approval.expiresAt,
      });
      if (job && job.state === "running") {
        this.moveJob(job, "blocked");
        this.settle(job.objectiveId);
      }
      return { approval: clone(approval), autoDenied: false };
    });
  }

  /** An approval is permission, not a delivery receipt. No second send/charge in a
   * sibling job or retry, even when a different session changes the command. */
  private riskHold(job: PlayJob, cls: string): boolean {
    const peers = this.jobsOf(job.objectiveId).filter((j) => j.project === job.project);
    if (peers.some((j) => j.deniedClasses.includes(cls))) return true;
    return (
      ["external", "financial", "deploy", "push", "merge"].includes(cls) &&
      [...this.approvalsById.values()].some(
        (a) =>
          a.objectiveId === job.objectiveId &&
          a.project === job.project &&
          a.riskClass === cls &&
          (a.state === "approved" || a.state === "pending"),
      )
    );
  }

  private closeApproval(
    a: PlayApprovalRequest,
    state: "approved" | "denied" | "expired" | "cancelled",
    extra: { via?: string; answer?: string } = {},
  ): PlayApprovalRequest {
    const at = this.iso();
    const next: PlayApprovalRequest = {
      ...a,
      state,
      answeredAt: at,
      ...(extra.via ? { answeredVia: extra.via } : {}),
      ...(extra.answer !== undefined ? { answer: extra.answer } : {}),
    };
    this.putApproval(next);
    const ids = { objectiveId: a.objectiveId, jobId: a.jobId, approvalId: a.approvalId };
    if (state === "expired")
      this.emit("approval.expired", `Expired (denied): ${a.action.summary}`, ids, {});
    else
      this.emit("approval.answered", `${state}: ${a.action.summary}`, ids, {
        decision: state,
        via: extra.via ?? null,
      });
    if (a.jobId && (state === "denied" || state === "expired") && a.riskClass) {
      const j = this.mustJob(a.jobId);
      if (!j.deniedClasses.includes(a.riskClass))
        this.putJob({ ...j, deniedClasses: [...j.deniedClasses, a.riskClass], updatedAt: at });
    }
    if (a.jobId && state !== "cancelled") {
      const j = this.mustJob(a.jobId);
      const stillWaiting = [...this.approvalsById.values()].some(
        (x) => x.jobId === a.jobId && x.state === "pending",
      );
      if (j.state === "blocked" && !stillWaiting) {
        this.moveJob(j, "running");
        this.settle(j.objectiveId);
      }
    }
    return next;
  }

  /**
   * Answer a pending approval under a `decision` grant (risky, question, or a
   * scope denial) or a `scope` grant (approving a scope request).
   */
  answerApproval(
    approvalId: string,
    grant: unknown,
    key: string | null,
    answer?: string,
  ): GrantOutcome<ApprovalAnswer> {
    const a = this.approvalsById.get(approvalId);
    if (!a) throw new PlayLedgerError("not_found", `No approval ${approvalId}`);
    const ids = { objectiveId: a.objectiveId, jobId: a.jobId, approvalId };
    return this.withGrant(
      grant,
      key,
      a.kind === "scope" ? ["scope", "decision"] : ["decision"],
      (g) => {
        const s = g.subject;
        if (s.approvalId !== approvalId) return { error: "mismatch", detail: "approvalId differs" };
        if (a.state !== "pending")
          return { error: "not_pending", detail: `approval is ${a.state}` };
        if (Date.parse(a.expiresAt) <= this.now().getTime())
          return { error: "not_pending", detail: "approval expired" };
        if (g.kind === "decision") {
          if (s.decision !== "approve" && s.decision !== "deny")
            return { error: "mismatch", detail: "decision must be approve or deny" };
          if (s.actionHash !== a.actionHash)
            return { error: "mismatch", detail: "actionHash differs" };
          if (s.sessionId !== a.sessionId)
            return { error: "mismatch", detail: "sessionId differs" };
          if (a.kind === "scope" && s.decision === "approve")
            return { error: "mismatch", detail: "approving a scope request needs a scope grant" };
          return null;
        }
        const o = a.objectiveId ? this.objectivesById.get(a.objectiveId) : undefined;
        if (!o || s.objectiveId !== o.objectiveId)
          return { error: "mismatch", detail: "objectiveId differs" };
        if (!strings(s.addProjects) || !sameSet(s.addProjects, a.addProjects ?? []))
          return { error: "mismatch", detail: "addProjects differ from the request" };
        if (s.planHash !== o.planHash) return { error: "stale", detail: "planHash differs" };
        return null;
      },
      (g) => {
        const decision: "approve" | "deny" =
          g.kind === "scope" ? "approve" : (g.subject.decision as "approve" | "deny");
        const closed = this.closeApproval(
          this.approvalsById.get(approvalId)!,
          decision === "approve" ? "approved" : "denied",
          {
            via: g.operator.via,
            answer,
          },
        );
        if (g.kind === "scope" && a.objectiveId) {
          const o = this.mustObjective(a.objectiveId);
          this.putObjective({
            ...o,
            authorizedProjects: [...new Set([...o.authorizedProjects, ...(a.addProjects ?? [])])],
            updatedAt: this.iso(),
          });
        }
        return { approval: clone(closed), decision, ...(answer !== undefined ? { answer } : {}) };
      },
      ids,
    );
  }

  /** Cancel a pending approval whose ask went away (session ended, superseded). */
  cancelApproval(approvalId: string): PlayApprovalRequest | null {
    return this.transact(() => {
      const a = this.approvalsById.get(approvalId);
      if (!a || a.state !== "pending") return null;
      return clone(this.closeApproval(a, "cancelled"));
    });
  }

  /** Expire pending approvals past `expiresAt` (expiry = denial). */
  expireApprovals(): PlayApprovalRequest[] {
    return this.transact(() => {
      const nowMs = this.now().getTime();
      const out: PlayApprovalRequest[] = [];
      for (const a of [...this.approvalsById.values()]) {
        if (a.state === "pending" && Date.parse(a.expiresAt) <= nowMs)
          out.push(clone(this.closeApproval(a, "expired")));
      }
      return out;
    });
  }

  // ── operator control ───────────────────────────────────────────────────

  /** `control` grant: cancel | pause | resume | retry_job. */
  control(objectiveId: string, grant: unknown, key: string | null): GrantOutcome<ControlResult> {
    const o = this.mustObjective(objectiveId);
    return this.withGrant(
      grant,
      key,
      ["control"],
      (g) => {
        const s = g.subject;
        if (s.objectiveId !== objectiveId)
          return { error: "mismatch", detail: "objectiveId differs" };
        switch (s.action) {
          case "cancel":
            return ["completed", "verified", "cancelled"].includes(o.state)
              ? { error: "not_pending", detail: `objective is ${o.state}` }
              : null;
          case "pause":
            return o.paused || !["authorized", "running", "blocked"].includes(o.state)
              ? {
                  error: "not_pending",
                  detail: o.paused ? "already paused" : `objective is ${o.state}`,
                }
              : null;
          case "resume": {
            const interrupted = this.jobsOf(objectiveId).filter((j) => j.state === "interrupted");
            if (!o.paused && o.state !== "interrupted" && !interrupted.length)
              return { error: "not_pending", detail: "nothing to resume" };
            if (
              (o.paused && Date.parse(g.issuedAt) < Date.parse(o.updatedAt)) ||
              interrupted.some((j) => j.endedAt && Date.parse(g.issuedAt) < Date.parse(j.endedAt))
            )
              return { error: "stale", detail: "resume predates interruption" };
            return null;
          }
          case "retry_job": {
            const j = typeof s.jobId === "string" ? this.jobsById.get(s.jobId) : undefined;
            if (!j || j.objectiveId !== objectiveId)
              return { error: "mismatch", detail: "jobId isn't a job of this objective" };
            if (!["failed", "interrupted"].includes(j.state))
              return { error: "not_pending", detail: `job is ${j.state}` };
            if (["cancelled", "verified", "completed"].includes(o.state) || o.paused)
              return {
                error: "not_pending",
                detail: `objective is ${o.paused ? "paused" : o.state}`,
              };
            if (j.endedAt && Date.parse(g.issuedAt) < Date.parse(j.endedAt))
              return { error: "stale", detail: "retry predates job stop" };
            if (j.attempts >= this.limits.maxAttemptsPerJob)
              return { error: "not_pending", detail: "job has used its attempts" };
            return null;
          }
          default:
            return { error: "mismatch", detail: "unknown control action" };
        }
      },
      (g) => {
        const s = g.subject;
        const abort: string[] = [];
        const live = (): PlayJob[] =>
          this.jobsOf(objectiveId).filter((j) => LIVE_JOB.includes(j.state));
        const cancelApprovals = (): void => {
          for (const a of [...this.approvalsById.values()]) {
            if (a.objectiveId === objectiveId && a.state === "pending")
              this.closeApproval(a, "cancelled");
          }
        };
        if (s.action === "cancel") {
          cancelApprovals();
          for (const j of this.jobsOf(objectiveId)) {
            if (LIVE_JOB.includes(j.state)) abort.push(j.jobId);
            if (canMoveJob(j.state, "cancelled"))
              this.moveJob(j, "cancelled", { error: "cancelled by operator" });
          }
          this.moveObjective(this.mustObjective(objectiveId), "cancelled", { paused: false });
        } else if (s.action === "pause") {
          cancelApprovals();
          for (const j of live()) {
            abort.push(j.jobId);
            this.moveJob(j, "interrupted", {
              attempts: Math.max(0, j.attempts - 1),
              error: "paused by operator",
            });
          }
          this.putObjective({
            ...this.mustObjective(objectiveId),
            paused: true,
            updatedAt: this.iso(),
          });
          this.emit(
            "objective.state",
            "Objective paused",
            { objectiveId },
            { paused: true, state: o.state },
          );
        } else if (s.action === "resume") {
          for (const j of this.jobsOf(objectiveId))
            if (j.state === "interrupted") this.moveJob(j, "queued", { error: null });
          const cur = this.mustObjective(objectiveId);
          if (cur.paused) {
            this.putObjective({ ...cur, paused: false, updatedAt: this.iso() });
            this.emit(
              "objective.state",
              "Objective resumed",
              { objectiveId },
              { paused: false, state: cur.state },
            );
          }
          const after = this.mustObjective(objectiveId);
          if (after.state === "interrupted") this.moveObjective(after, "running", { error: null });
          this.settle(objectiveId);
        } else {
          const j = this.mustJob(s.jobId as string);
          this.moveJob(j, "queued", { error: null });
          const cur = this.mustObjective(objectiveId);
          if (cur.state === "failed" || cur.state === "interrupted")
            this.moveObjective(cur, "running", { error: null });
          this.settle(objectiveId);
        }
        return { objective: clone(this.mustObjective(objectiveId)), abort };
      },
      { objectiveId },
    );
  }

  /** `verify` grant: the operator accepts the delivery evidence; completed → verified. */
  verify(
    objectiveId: string,
    grant: unknown,
    key: string | null,
    checkedHash: string | null = null,
  ): GrantOutcome<PlayObjective> {
    const o = this.mustObjective(objectiveId);
    return this.withGrant(
      grant,
      key,
      ["verify"],
      (g) => {
        if (g.subject.objectiveId !== objectiveId)
          return { error: "mismatch", detail: "objectiveId differs" };
        if (o.state !== "completed" && o.state !== "failed")
          return { error: "not_pending", detail: `objective is ${o.state}` };
        if (o.state !== "completed" || !checkedHash || g.subject.evidenceHash !== checkedHash)
          return { error: "stale", detail: "Job proof is missing or no longer current" };
        const jobs = this.jobsOf(objectiveId);
        if (
          !jobs.length ||
          jobs.some((j) => j.state !== "completed" || completionProblem(j)) ||
          o.proposal.acceptanceCriteria.some((c) => !jobs.some((j) => j.criteria.includes(c.id)))
        )
          return { error: "stale", detail: "Incomplete job or acceptance evidence" };
        if (g.subject.evidenceHash !== this.evidenceHashOf(objectiveId))
          return { error: "stale", detail: "evidence changed since it was reviewed" };
        return null;
      },
      (g) =>
        clone(
          this.moveObjective(this.mustObjective(objectiveId), "verified", {
            verifiedBy: { via: g.operator.via, at: this.iso() },
          }),
        ),
      { objectiveId },
    );
  }

  // ── artifacts ──────────────────────────────────────────────────────────

  /** Record an artifact already saved under `play/artifacts/<objectiveId>/`. */
  addArtifact(input: Omit<PlayArtifact, "id" | "addedAt">): PlayArtifact {
    return this.transact(() => {
      this.mustObjective(input.objectiveId);
      const artifact: PlayArtifact = {
        ...input,
        id: `pf_${crypto.randomBytes(12).toString("hex")}`,
        addedAt: this.iso(),
      };
      this.put(this.artifactsById, this.tx!.artifacts, artifact.id, artifact);
      this.emit(
        "artifact.added",
        `Artifact: ${artifact.name}`,
        { objectiveId: input.objectiveId, jobId: input.jobId },
        {
          artifactId: artifact.id,
          kind: artifact.kind,
          bytes: artifact.bytes,
          contentType: artifact.contentType,
          ...(artifact.caption ? { caption: artifact.caption } : {}),
          ...(artifact.criterionId ? { criterionId: artifact.criterionId } : {}),
          ...(artifact.url ? { url: artifact.url } : {}),
        },
      );
      return clone(artifact);
    });
  }

  // ── restart ────────────────────────────────────────────────────────────

  /**
   * After a restart: live jobs → interrupted (their asks cancelled), their
   * queued independent work stays eligible. Live attempts need fresh control.
   * Worktree and session paths stay on the job for reconciliation.
   */
  recover(): { objectives: string[]; jobs: string[] } {
    return this.transact(() => {
      const jobs: string[] = [];
      const objectives = new Set<string>();
      for (const a of [...this.approvalsById.values()]) {
        if (
          a.state === "pending" &&
          a.jobId &&
          LIVE_JOB.includes(this.jobsById.get(a.jobId)?.state ?? "planned")
        ) {
          this.closeApproval(a, "cancelled");
        }
      }
      for (const j of [...this.jobsById.values()]) {
        const cur = this.mustJob(j.jobId);
        if (!LIVE_JOB.includes(cur.state)) continue;
        this.moveJob(cur, "interrupted", {
          attempts: Math.max(0, cur.attempts - 1),
          error:
            "Service restarted; inspect existing work and reconcile any approved actions before resume or retry_job",
        });
        jobs.push(j.jobId);
        objectives.add(j.objectiveId);
      }
      // A crash between jobs must not park already authorized queued work.
      for (const o of this.objectivesById.values()) {
        if (!o.paused && (o.state === "running" || o.state === "blocked"))
          this.settle(o.objectiveId);
      }
      return { objectives: [...objectives], jobs };
    });
  }

  /** Objectives still open (not ended); for the service's status and stop guard. */
  openObjectives(): PlayObjective[] {
    return this.objectives().filter((o) => !ENDED_OBJECTIVE.includes(o.state));
  }
}
