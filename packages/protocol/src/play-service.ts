// Play service (`/play/v1`): objectives, jobs, approvals, grants and events.
// The contract is shared with Pew (authorization) and DAVE (evidence intake);
// see docs/play-service.md. Additive changes only.

/** DAVE's executable proposal (`dave.objective-proposal/v1`). */
export interface PlayProposal {
  schema: "dave.objective-proposal/v1";
  proposalId: string;
  revision: string;
  idempotencyKey: string;
  title: string;
  outcome: string;
  basis: "confirmed" | "inferred";
  executable: boolean;
  nonExecutableReason?: "tentative" | "human_only" | "blocked" | "closed" | "no_target";
  targets: { path: string; name: string; daveProjectId: string; role: "primary" | "related" }[];
  definitionOfDone: string[];
  acceptanceCriteria: { id: string; text: string }[];
  context: string;
  dependencies: string[];
  uncertainties: string[];
  humanOnly: string[];
  constraints: {
    noDeploy: true;
    noMerge: true;
    noPush: true;
    noDependencyChanges: true;
    noExternalComms: true;
    noCredentialChanges: true;
    extra: string[];
  };
  sourceRefs: { kind: string; id: string; label: string; observedAt?: string }[];
  targetItemIds: string[];
  updatedAt: string;
}

export type PlayGrantKind = "plan" | "execute" | "scope" | "decision" | "control" | "verify";

/** An operator authorization minted by Pew (or by the desktop app inside Play). */
export interface PlayGrant {
  v: 1;
  grantId: string;
  kind: PlayGrantKind;
  operator: { id: string; via: "voice" | "phone" | "desktop" };
  subject: Record<string, unknown>;
  issuedAt: string;
  expiresAt: string;
  nonce: string;
  mac: string;
}

export type PlayGrantError =
  "stale" | "expired" | "replayed" | "mismatch" | "bad_mac" | "not_pending";

export type PlayObjectiveState =
  | "planning"
  | "awaiting_approval"
  | "authorized"
  | "running"
  | "blocked"
  | "completed"
  | "failed"
  | "cancelled"
  | "interrupted"
  | "verified";

export type PlayJobState =
  | "planned"
  | "queued"
  | "running"
  | "blocked"
  | "completed"
  | "failed"
  | "cancelled"
  | "interrupted";

/** One job of a plan, as the captain proposed it. */
export interface PlayPlanJob {
  key: string;
  /** Absolute path of the project (a target's main checkout). */
  project: string;
  title: string;
  text: string;
  dependsOn: string[];
  /** Acceptance criteria ids it covers. */
  criteria: string[];
  parallelSafe: boolean;
}

export interface PlayPlan {
  jobs: PlayPlanJob[];
  summary: string;
}

export type PlayCriterionStatus = "claimed_pass" | "claimed_fail" | "unknown";

export interface PlayCheck {
  name: string;
  command?: string;
  exitCode: number | null;
  /** True when the runtime saw the command run and its exit code; false: the coder's claim. */
  observed: boolean;
}

/**
 * image | video | report (pdf, md, txt, html) | preview (a link, e.g. a local
 * dev server or a deploy preview; never fetched by Play). `screenshot`,
 * `recording` and `other` are kept only for artifacts recorded before
 * `artifacts.v2`; new ones are image | video | report | preview.
 */
export type PlayArtifactKind =
  "image" | "video" | "report" | "preview" | "screenshot" | "recording" | "other";

export interface PlayArtifact {
  id: string;
  name: string;
  kind: PlayArtifactKind;
  /** 0 for a preview (a link, no bytes). */
  bytes: number;
  /** Sniffed from the bytes; `text/uri-list` for a preview. */
  contentType: string;
  jobId: string;
  objectiveId: string;
  addedAt: string;
  /** What it shows, in a sentence (sanitized). */
  caption?: string;
  /** The acceptance criterion it is evidence for. */
  criterionId?: string;
  /** A preview's http(s) URL. */
  url?: string;
}

/** An artifact as the evidence export lists it (no file paths). */
export interface PlayEvidenceArtifact {
  id: string;
  kind: PlayArtifactKind;
  name: string;
  contentType: string;
  bytes: number;
  caption?: string;
  criterionId?: string;
  url?: string;
}

/** A job's delivery evidence: observed (git) and claimed (the coder's report). */
export interface PlayJobEvidence {
  baseCommit: string | null;
  headCommit: string | null;
  commits: { sha: string; subject: string; trailers: boolean }[];
  changedFiles: string[];
  diffStat: string;
  checks: PlayCheck[];
  criteria: { id: string; status: PlayCriterionStatus; note: string }[];
  risks: string[];
  blockers: string[];
  decisionsNeeded: string[];
  summary: string;
  artifacts: string[];
  /** True once the coder called report_evidence. */
  reported: boolean;
}

export interface PlayJob {
  jobId: string;
  objectiveId: string;
  key: string;
  project: string;
  title: string;
  text: string;
  dependsOn: string[];
  criteria: string[];
  parallelSafe: boolean;
  state: PlayJobState;
  attempts: number;
  /** A follow-up the captain started during execution. */
  followUp: boolean;
  worktree: string | null;
  branch: string | null;
  sessionPath: string | null;
  sessionId: string | null;
  /** The Fleet machine the job's coder runs (ran) on; absent or null = this computer. */
  machine?: string | null;
  /** Risk classes the operator denied in this job: later requests are denied at once. */
  deniedClasses: string[];
  evidence: PlayJobEvidence | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  endedAt: string | null;
}

export interface PlayObjective {
  objectiveId: string;
  idempotencyKey: string;
  source: { system: "dave"; proposalId: string; revision: string };
  proposal: PlayProposal;
  state: PlayObjectiveState;
  paused: boolean;
  channelId: string | null;
  plan: PlayPlan | null;
  planHash: string | null;
  /** Projects the execute grant (and later scope grants) authorized. */
  authorizedProjects: string[];
  jobIds: string[];
  createdAt: string;
  updatedAt: string;
  authorizedAt: string | null;
  completedAt: string | null;
  verifiedBy: { via: string; at: string } | null;
  evidenceHash: string | null;
  error: string | null;
}

export type PlayApprovalKind = "risky" | "question" | "scope";
export type PlayApprovalState = "pending" | "approved" | "denied" | "expired" | "cancelled";

export interface PlayApprovalRequest {
  approvalId: string;
  kind: PlayApprovalKind;
  objectiveId?: string;
  jobId?: string;
  channelId: string;
  sessionId: string;
  askId: string;
  project: string;
  /** The risk class (push, merge, deploy, destructive, credential, dependency, external, financial). */
  riskClass?: string;
  action: { summary: string; detail: string };
  why: string;
  consequence: string;
  blocksDelivery: boolean;
  actionHash: string;
  options?: string[];
  /** Scope requests: the projects to add. */
  addProjects?: string[];
  state: PlayApprovalState;
  createdAt: string;
  expiresAt: string;
  answeredAt?: string;
  answeredVia?: string;
  answer?: string;
}

export type PlayEventType =
  | "objective.created"
  | "objective.planned"
  | "objective.authorized"
  | "objective.state"
  | "job.state"
  | "job.evidence"
  | "approval.requested"
  | "approval.answered"
  | "approval.expired"
  | "artifact.added"
  | "grant.accepted"
  | "grant.rejected"
  | "request.opened"
  | "request.answered"
  | "request.closed";

/**
 * A question a captain or coder in a Play channel is waiting on (the requests
 * tray), as `GET /play/v1/requests` lists it. `riskyStep` questions are a
 * coder's risky-step confirmation: listed, but never answerable with a
 * `control` answer grant.
 */
export interface PlayOpenRequest {
  requestId: string;
  channelId: string;
  sessionId: string;
  askId: string;
  /** captain or coder (the coder's project). */
  role: "captain" | "coder";
  project: string | null;
  /** The first question's text (all questions are in `questions`). */
  question: string;
  /** The first question's option values (labels when no value). */
  options: string[];
  questions: {
    id: string;
    question: string;
    kind: "confirm" | "choice" | "multi" | "text";
    detail?: string;
    options?: { label: string; value?: string }[];
    allowOther?: boolean;
  }[];
  askedAt: string;
  riskyStep: boolean;
}

export interface PlayEvent {
  seq: number;
  at: string;
  type: PlayEventType;
  objectiveId?: string;
  jobId?: string;
  approvalId?: string;
  summary: string;
  data: Record<string, unknown>;
}

/** An objective as the API returns it: with its jobs, approvals and evidence summary. */
export interface PlayObjectiveView extends PlayObjective {
  jobs: PlayJob[];
  approvals: PlayApprovalRequest[];
  evidence: {
    file: string;
    /** GET /objectives[/:id]: all jobs still have passing evidence at their clean HEADs. */
    current?: boolean;
    jobsCompleted: number;
    jobsTotal: number;
    artifacts: PlayArtifact[];
  };
}

/** `~/.ezcoder/play/service.json` (0600): how Pew and the desktop app reach the service. */
export interface PlayServiceInfo {
  schemaVersion: 1;
  pid: number;
  port: number;
  token: string;
  version: string;
  startedAt: string;
  /** Set when the desktop app launched it: the app's version. */
  appVersion?: string;
  /** Always true: the service outlives whoever started it. */
  persistent?: true;
}

export interface PlayServiceHealth {
  version: string;
  schemaVersion: 1;
  leaseHolder: boolean;
  /** Additive: jobs running now (the app replaces an old service only when 0). */
  runningJobs?: number;
  persistent?: boolean;
  pid?: number;
  appVersion?: string;
  /**
   * Additive: capabilities, e.g. "objectives", "approvals", "channels",
   * "requests" (/play/v1/requests), "artifacts.v2" (image/video/report/preview
   * artifacts and GET /play/v1/artifacts), "login-item" (play-service install).
   */
  features?: string[];
}

/** `~/.ezcoder/play/evidence/<objectiveId>.json`, read by DAVE's work watcher. */
export interface PlayEvidenceExport {
  schema: "play.evidence/v1";
  objectiveId: string;
  source: { system: "dave"; proposalId: string; revision: string };
  state: PlayObjectiveState;
  updatedAt: string;
  jobs: {
    jobId: string;
    project: string;
    state: PlayJobState;
    worktree: string | null;
    branch: string | null;
    baseCommit: string | null;
    headCommit: string | null;
    commits: { sha: string; subject: string }[];
    changedFiles: string[];
    checks: { name: string; exitCode: number | null; observed: boolean }[];
    criteria: { id: string; status: PlayCriterionStatus; note: string }[];
    risks: string[];
    blockers: string[];
    /** Additive (`artifacts.v2`): the job's images, videos, reports and previews. */
    artifacts: PlayEvidenceArtifact[];
  }[];
  verifiedBy?: { via: string; at: string };
}
