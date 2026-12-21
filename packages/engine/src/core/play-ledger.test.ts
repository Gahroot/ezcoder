import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PlayGrantKind, PlayJobEvidence, PlayPlan, PlayProposal } from "@prestyj/protocol";
import { expectPrivateEntry } from "../test-support/private-file.js";
import { PlayLedger, PlayLedgerError, planHashOf, type PlayLedgerLimits } from "./play-ledger.js";
import { canonicalJson, mintGrant, pairOperator, sha256Hex } from "./play-ledger-grants.js";

let tmp: string;
let playDir: string;
let key: string;
let now: Date;
const A = "/repos/app";
const B = "/repos/api";

function proposal(over: Partial<PlayProposal> = {}): PlayProposal {
  const proposalId = over.proposalId ?? "0123456789abcdef";
  const revision = over.revision ?? "fedcba9876543210";
  return {
    schema: "dave.objective-proposal/v1",
    proposalId,
    revision,
    idempotencyKey: `dave:${proposalId}:${revision}`,
    title: "Ship the export",
    outcome: "Clients can export reports",
    basis: "confirmed",
    executable: true,
    targets: [
      { path: A, name: "app", daveProjectId: "u1", role: "primary" },
      { path: B, name: "api", daveProjectId: "u2", role: "related" },
    ],
    definitionOfDone: ["export works"],
    acceptanceCriteria: [
      { id: "ac1", text: "CSV export" },
      { id: "ac2", text: "API endpoint" },
    ],
    context: "Build an export. DAVE-Objective: 0123456789abcdef",
    dependencies: [],
    uncertainties: [],
    humanOnly: [],
    constraints: {
      noDeploy: true,
      noMerge: true,
      noPush: true,
      noDependencyChanges: true,
      noExternalComms: true,
      noCredentialChanges: true,
      extra: [],
    },
    sourceRefs: [{ kind: "meeting", id: "m1", label: "Kickoff" }],
    targetItemIds: ["i1"],
    updatedAt: "2026-12-07T09:00:00.000Z",
    ...over,
  };
}

const PLAN: PlayPlan = {
  summary: "API first, then the app",
  jobs: [
    {
      key: "api",
      project: B,
      title: "API endpoint",
      text: "Add /export",
      dependsOn: [],
      criteria: ["ac2"],
      parallelSafe: false,
    },
    {
      key: "app",
      project: A,
      title: "Export button",
      text: "Call /export",
      dependsOn: ["api"],
      criteria: ["ac1"],
      parallelSafe: false,
    },
  ],
};

function grant(kind: PlayGrantKind, subject: Record<string, unknown>, ttlMs?: number) {
  return mintGrant(key, { kind, subject, now, ttlMs, operator: { id: "dev1", via: "phone" } });
}

function open(limits: Partial<PlayLedgerLimits> = {}): PlayLedger {
  return PlayLedger.open({ playDir, now: () => now, limits });
}

function submitted(ledger: PlayLedger, p = proposal()) {
  const res = ledger.submit(
    p,
    grant("plan", { idempotencyKey: p.idempotencyKey, proposalRevision: p.revision }),
    key,
  );
  if (!res.ok) throw new Error(res.error);
  return res.value.objective;
}

function authorized(ledger: PlayLedger, plan: PlayPlan = PLAN) {
  const o = submitted(ledger);
  const { planHash } = ledger.setPlan(o.objectiveId, plan);
  const res = ledger.authorize(
    o.objectiveId,
    grant("execute", {
      objectiveId: o.objectiveId,
      planHash,
      proposalRevision: o.source.revision,
      projects: [A, B],
    }),
    key,
  );
  if (!res.ok) throw new Error(res.error);
  return res.value;
}

const EVIDENCE: PlayJobEvidence = {
  baseCommit: "a".repeat(40),
  headCommit: "b".repeat(40),
  commits: [{ sha: "b".repeat(40), subject: "Add export", trailers: true }],
  changedFiles: ["src/export.ts"],
  diffStat: "1 file changed",
  checks: [{ name: "test", exitCode: 0, observed: true }],
  criteria: ["ac1", "ac2"].map((id) => ({ id, status: "claimed_pass", note: "" })),
  risks: [],
  blockers: [],
  decisionsNeeded: [],
  summary: "done",
  artifacts: [],
  reported: true,
};

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ez-play-ledger-"));
  playDir = path.join(tmp, "play");
  key = pairOperator(playDir, false) as string;
  now = new Date("2026-12-07T10:00:00.000Z");
});

afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("submission", () => {
  it("creates an objective in planning, idempotently by idempotencyKey", () => {
    const ledger = open();
    const p = proposal();
    const g = grant("plan", { idempotencyKey: p.idempotencyKey, proposalRevision: p.revision });
    const first = ledger.submit(p, g, key);
    expect(first).toMatchObject({
      ok: true,
      value: { created: true, objective: { state: "planning" } },
    });
    // The same request again (network retry): same objective, no duplicate, no replay error.
    const again = ledger.submit(p, g, key);
    expect(again).toMatchObject({ ok: true, value: { created: false } });
    if (!first.ok || !again.ok) throw new Error("unreachable");
    expect(again.value.objective.objectiveId).toBe(first.value.objective.objectiveId);
    expect(first.value.objective.objectiveId).toMatch(/^po_/);
    expect(ledger.objectives()).toHaveLength(1);
    const types = ledger.events().events.map((e) => e.type);
    expect(types).toEqual(["grant.accepted", "objective.created"]);
  });

  it("a new revision is a new objective", () => {
    const ledger = open();
    submitted(ledger);
    submitted(ledger, proposal({ revision: "1111111111111111" }));
    expect(ledger.objectives()).toHaveLength(2);
  });

  it("refuses non-executable and malformed proposals", () => {
    const ledger = open();
    const p = proposal({ executable: false, nonExecutableReason: "human_only" });
    expect(() => ledger.submit(p, grant("plan", {}), key)).toThrow(/not executable \(human_only\)/);
    expect(() => ledger.submit(proposal({ idempotencyKey: "x" }), grant("plan", {}), key)).toThrow(
      PlayLedgerError,
    );
    expect(() => ledger.submit(proposal({ targets: [] }), grant("plan", {}), key)).toThrow(
      /targets/,
    );
  });

  it("rejects bad grants with the contract's reasons and audits each", () => {
    const ledger = open();
    const p = proposal();
    const subject = { idempotencyKey: p.idempotencyKey, proposalRevision: p.revision };
    expect(
      ledger.submit(p, { ...grant("plan", subject), mac: "00".repeat(32) }, key),
    ).toMatchObject({ ok: false, error: "bad_mac" });
    expect(
      ledger.submit(p, grant("plan", { ...subject, proposalRevision: "2222222222222222" }), key),
    ).toMatchObject({ ok: false, error: "stale" });
    expect(
      ledger.submit(p, grant("plan", { ...subject, idempotencyKey: "dave:other" }), key),
    ).toMatchObject({ ok: false, error: "mismatch" });
    expect(ledger.submit(p, grant("control", subject), key)).toMatchObject({
      ok: false,
      error: "mismatch",
    });
    const old = grant("plan", subject);
    now = new Date(now.getTime() + 20 * 60_000);
    expect(ledger.submit(p, old, key)).toMatchObject({ ok: false, error: "expired" });
    expect(ledger.submit(p, grant("plan", subject), null)).toMatchObject({
      ok: false,
      error: "bad_mac",
    });
    expect(ledger.objectives()).toHaveLength(0);
    const rejected = ledger
      .events()
      .events.filter((e) => e.type === "grant.rejected")
      .map((e) => e.data.reason);
    expect(rejected).toEqual(["bad_mac", "stale", "mismatch", "mismatch", "expired", "bad_mac"]);
  });

  it("never accepts a nonce twice", () => {
    const ledger = open();
    const o = submitted(ledger);
    const g = grant("control", { objectiveId: o.objectiveId, action: "cancel" });
    expect(ledger.control(o.objectiveId, g, key)).toMatchObject({ ok: true });
    expect(ledger.control(o.objectiveId, g, key)).toMatchObject({ ok: false, error: "replayed" });
  });
});

describe("plan and authorization", () => {
  it("plans into awaiting_approval with planned jobs and a planHash", () => {
    const ledger = open();
    const o = submitted(ledger);
    const { objective, planHash } = ledger.setPlan(o.objectiveId, PLAN);
    expect(planHash).toBe(planHashOf(PLAN));
    expect(objective.state).toBe("awaiting_approval");
    expect(ledger.jobsOf(o.objectiveId).map((j) => [j.key, j.state])).toEqual([
      ["api", "planned"],
      ["app", "planned"],
    ]);
  });

  it("validates plans: scope, dependencies, cycles, criteria, budget", () => {
    const ledger = open({ maxJobsPerObjective: 2 });
    const o = submitted(ledger);
    const job = PLAN.jobs[0]!;
    const bad = (jobs: PlayPlan["jobs"]) => () =>
      ledger.setPlan(o.objectiveId, { summary: "", jobs });
    expect(bad([{ ...job, project: "/elsewhere" }])).toThrow(/outside the objective's scope/);
    expect(bad([{ ...job, dependsOn: ["nope"] }])).toThrow(/bad dependency/);
    expect(
      bad([
        { ...job, key: "a", dependsOn: ["b"] },
        { ...job, key: "b", dependsOn: ["a"] },
      ]),
    ).toThrow(/cycle/);
    expect(bad([{ ...job, criteria: ["ac9"] }])).toThrow(/unknown acceptance criterion/);
    expect(bad([job, { ...job, key: "b" }, { ...job, key: "c" }])).toThrow(/at most 2 jobs/);
    expect(ledger.objective(o.objectiveId)?.state).toBe("planning");
  });

  it("re-planning replaces the planned jobs and invalidates the old planHash", () => {
    const ledger = open();
    const o = submitted(ledger);
    const first = ledger.setPlan(o.objectiveId, PLAN).planHash;
    const second = ledger.setPlan(o.objectiveId, { ...PLAN, summary: "changed" }).planHash;
    expect(ledger.jobsOf(o.objectiveId)).toHaveLength(2);
    const res = ledger.authorize(
      o.objectiveId,
      grant("execute", {
        objectiveId: o.objectiveId,
        planHash: first,
        proposalRevision: o.source.revision,
        projects: [A, B],
      }),
      key,
    );
    expect(res).toMatchObject({ ok: false, error: "stale" });
    expect(second).not.toBe(first);
  });

  it("authorizes exactly the plan and scope; then nothing is pending", () => {
    const ledger = open();
    const o = submitted(ledger);
    const { planHash } = ledger.setPlan(o.objectiveId, PLAN);
    const sub = {
      objectiveId: o.objectiveId,
      planHash,
      proposalRevision: o.source.revision,
      projects: [A, B],
    };
    expect(
      ledger.authorize(o.objectiveId, grant("execute", { ...sub, projects: [A] }), key),
    ).toMatchObject({ error: "mismatch" });
    expect(
      ledger.authorize(o.objectiveId, grant("execute", { ...sub, projects: [A, B, "/x"] }), key),
    ).toMatchObject({ error: "mismatch" });
    expect(
      ledger.authorize(
        o.objectiveId,
        grant("execute", { ...sub, proposalRevision: "3333333333333333" }),
        key,
      ),
    ).toMatchObject({ error: "stale" });
    expect(
      ledger.authorize(o.objectiveId, grant("execute", { ...sub, objectiveId: "po_other" }), key),
    ).toMatchObject({ error: "mismatch" });
    const ok = ledger.authorize(o.objectiveId, grant("execute", sub), key);
    expect(ok).toMatchObject({
      ok: true,
      value: { state: "authorized", authorizedProjects: [A, B] },
    });
    expect(ledger.jobsOf(o.objectiveId).every((j) => j.state === "queued")).toBe(true);
    expect(ledger.authorize(o.objectiveId, grant("execute", sub), key)).toMatchObject({
      error: "not_pending",
    });
  });
});

describe("scheduling", () => {
  it("claims atomically, in dependency order, one job per repository", () => {
    const ledger = open();
    const o = authorized(ledger, {
      summary: "",
      jobs: [
        {
          key: "api",
          project: B,
          title: "API",
          text: "x",
          dependsOn: [],
          criteria: [],
          parallelSafe: false,
        },
        {
          key: "api2",
          project: B,
          title: "API 2",
          text: "x",
          dependsOn: [],
          criteria: [],
          parallelSafe: false,
        },
        {
          key: "app",
          project: A,
          title: "App",
          text: "x",
          dependsOn: ["api"],
          criteria: [],
          parallelSafe: false,
        },
      ],
    });
    const first = ledger.claimNext();
    expect(first).toMatchObject({ key: "api", state: "running", attempts: 1 });
    expect(ledger.objective(o.objectiveId)?.state).toBe("running");
    expect(ledger.claimNext()).toBeNull(); // api2: repo busy; app: waits for api
    ledger.attachJob(first!.jobId, { worktree: "/wt", branch: "play/api" });
    ledger.setEvidence(first!.jobId, EVIDENCE);
    ledger.finishJob(first!.jobId, "completed");
    const next = [ledger.claimNext(), ledger.claimNext()].map((j) => j?.key).sort();
    expect(next).toEqual(["api2", "app"]);
    expect(ledger.claimNext()).toBeNull();
  });

  it("lets parallel-safe jobs share a repository and respects global concurrency", () => {
    const ledger = open({ globalConcurrency: 2 });
    authorized(ledger, {
      summary: "",
      jobs: ["a", "b", "c"].map((k) => ({
        key: k,
        project: A,
        title: k,
        text: "x",
        dependsOn: [],
        criteria: [],
        parallelSafe: true,
      })),
    });
    expect(ledger.claimNext()?.key).toBe("a");
    expect(ledger.claimNext()?.key).toBe("b");
    expect(ledger.claimNext()).toBeNull();
    expect(ledger.liveJobs()).toHaveLength(2);
  });

  it("completes the objective when every job completes, then verifies only with matching evidence", () => {
    const ledger = open();
    const o = authorized(ledger);
    for (let i = 0; i < 2; i++) {
      const j = ledger.claimNext()!;
      ledger.attachJob(j.jobId, {
        worktree: `/wt/${j.key}`,
        branch: `play/x/${j.key}`,
        sessionId: "s",
        sessionPath: "/s",
      });
      ledger.setEvidence(j.jobId, EVIDENCE);
      ledger.finishJob(j.jobId, "completed");
    }
    const done = ledger.objective(o.objectiveId)!;
    expect(done.state).toBe("completed");
    expect(done.completedAt).not.toBeNull();
    const hash = ledger.evidenceHashOf(o.objectiveId);
    expect(
      ledger.verify(
        o.objectiveId,
        grant("verify", { objectiveId: o.objectiveId, evidenceHash: "0".repeat(64) }),
        key,
      ),
    ).toMatchObject({
      error: "stale",
    });
    const ok = ledger.verify(
      o.objectiveId,
      grant("verify", { objectiveId: o.objectiveId, evidenceHash: hash }),
      key,
      hash,
    );
    expect(ok).toMatchObject({
      ok: true,
      value: { state: "verified", verifiedBy: { via: "phone" } },
    });
  });

  it("verify before completion is not_pending", () => {
    const ledger = open();
    const o = authorized(ledger);
    const res = ledger.verify(
      o.objectiveId,
      grant("verify", {
        objectiveId: o.objectiveId,
        evidenceHash: ledger.evidenceHashOf(o.objectiveId),
      }),
      key,
    );
    expect(res).toMatchObject({ ok: false, error: "not_pending" });
  });

  it("fails the objective when a job fails and its dependents can't run; retry_job within budget", () => {
    const ledger = open();
    const o = authorized(ledger);
    const api = ledger.claimNext()!;
    ledger.finishJob(api.jobId, "failed", "tests failed");
    expect(ledger.objective(o.objectiveId)?.state).toBe("failed");
    const retry = ledger.control(
      o.objectiveId,
      grant("control", { objectiveId: o.objectiveId, action: "retry_job", jobId: api.jobId }),
      key,
    );
    expect(retry).toMatchObject({ ok: true, value: { objective: { state: "running" } } });
    const again = ledger.claimNext()!;
    expect(again).toMatchObject({ jobId: api.jobId, attempts: 2 });
    ledger.finishJob(again.jobId, "failed");
    const noMore = ledger.control(
      o.objectiveId,
      grant("control", { objectiveId: o.objectiveId, action: "retry_job", jobId: api.jobId }),
      key,
    );
    expect(noMore).toMatchObject({ ok: false, error: "not_pending" });
  });

  it("reports jobs past their wall-time budget", () => {
    const ledger = open({ maxJobWallMs: 60_000 });
    authorized(ledger);
    const j = ledger.claimNext()!;
    expect(ledger.overdueJobs()).toHaveLength(0);
    now = new Date(now.getTime() + 61_000);
    expect(ledger.overdueJobs().map((x) => x.jobId)).toEqual([j.jobId]);
  });

  it("refuses invalid transitions and leaves no trace", () => {
    const ledger = open();
    const o = authorized(ledger);
    const before = ledger.lastSeq;
    const queued = ledger.jobsOf(o.objectiveId)[0]!;
    expect(() => ledger.finishJob(queued.jobId, "completed")).toThrow(/not live/);
    expect(() => ledger.setPlan(o.objectiveId, PLAN)).toThrow(/can't be re-planned/);
    expect(ledger.lastSeq).toBe(before);
    const reopened = open();
    expect(reopened.lastSeq).toBe(before);
  });

  it("adds follow-up jobs only within authorized scope and budget", () => {
    const ledger = open({ maxJobsPerObjective: 3 });
    const o = authorized(ledger);
    const extra = {
      key: "docs",
      project: A,
      title: "Docs",
      text: "x",
      dependsOn: ["app"],
      criteria: [],
      parallelSafe: false,
    };
    expect(ledger.addFollowUpJob(o.objectiveId, extra)).toMatchObject({
      state: "queued",
      followUp: true,
    });
    expect(() => ledger.addFollowUpJob(o.objectiveId, { ...extra, key: "more" })).toThrow(
      /already has 3 jobs/,
    );
  });
});

describe("approvals", () => {
  function blocked(ledger: PlayLedger) {
    const o = authorized(ledger);
    const j = ledger.claimNext()!;
    const { approval } = ledger.requestApproval({
      kind: "risky",
      jobId: j.jobId,
      channelId: "c1",
      sessionId: "sess1",
      askId: "ask1",
      project: B,
      riskClass: "push",
      action: { summary: "Push the branch", detail: "git push origin play/x/api" },
      why: "to open a PR",
      consequence: "the branch becomes public",
      blocksDelivery: true,
    });
    return { o, j, approval };
  }

  it("blocks the job and objective until answered; a second answer is not_pending", () => {
    const ledger = open();
    const { o, j, approval } = blocked(ledger);
    expect(approval).toMatchObject({
      state: "pending",
      objectiveId: o.objectiveId,
      actionHash: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(ledger.job(j.jobId)?.state).toBe("blocked");
    expect(ledger.objective(o.objectiveId)?.state).toBe("blocked");
    expect(ledger.approvals({ state: "pending" })).toHaveLength(1);
    const subject = {
      approvalId: approval.approvalId,
      actionHash: approval.actionHash,
      sessionId: "sess1",
      decision: "approve",
    };
    expect(
      ledger.answerApproval(
        approval.approvalId,
        grant("decision", { ...subject, actionHash: "0".repeat(64) }),
        key,
      ),
    ).toMatchObject({
      error: "mismatch",
    });
    expect(
      ledger.answerApproval(
        approval.approvalId,
        grant("decision", { ...subject, sessionId: "other" }),
        key,
      ),
    ).toMatchObject({ error: "mismatch" });
    const ok = ledger.answerApproval(approval.approvalId, grant("decision", subject), key, "go");
    expect(ok).toMatchObject({
      ok: true,
      value: {
        decision: "approve",
        approval: { state: "approved", answeredVia: "phone", answer: "go" },
      },
    });
    expect(ledger.job(j.jobId)?.state).toBe("running");
    expect(ledger.objective(o.objectiveId)?.state).toBe("running");
    expect(
      ledger.answerApproval(approval.approvalId, grant("decision", subject), key),
    ).toMatchObject({ error: "not_pending" });
  });

  it("a denial is remembered: the same risk class in that job is denied at once", () => {
    const ledger = open();
    const { j, approval } = blocked(ledger);
    const subject = {
      approvalId: approval.approvalId,
      actionHash: approval.actionHash,
      sessionId: "sess1",
      decision: "deny",
    };
    expect(
      ledger.answerApproval(approval.approvalId, grant("decision", subject), key),
    ).toMatchObject({ ok: true, value: { decision: "deny" } });
    expect(ledger.job(j.jobId)?.deniedClasses).toEqual(["push"]);
    const again = ledger.requestApproval({
      kind: "risky",
      jobId: j.jobId,
      channelId: "c1",
      sessionId: "sess1",
      askId: "ask2",
      project: B,
      riskClass: "push",
      action: { summary: "Push differently", detail: "git push --force" },
      why: "",
      consequence: "",
      blocksDelivery: true,
    });
    expect(again).toMatchObject({
      autoDenied: true,
      approval: { state: "denied", answeredVia: "auto" },
    });
    expect(ledger.job(j.jobId)?.state).toBe("running");
  });

  it("expires into denial and unblocks the job", () => {
    const ledger = open();
    const { j, approval } = blocked(ledger);
    expect(Date.parse(approval.expiresAt) - now.getTime()).toBe(24 * 60 * 60_000);
    now = new Date(Date.parse(approval.expiresAt) + 1);
    expect(ledger.expireApprovals().map((a) => a.state)).toEqual(["expired"]);
    expect(ledger.job(j.jobId)).toMatchObject({ state: "running", deniedClasses: ["push"] });
    expect(ledger.events().events.some((e) => e.type === "approval.expired")).toBe(true);
  });

  it("approves a scope request with a scope grant, widening the authorized projects", () => {
    const ledger = open();
    const o = submitted(
      ledger,
      proposal({ targets: [{ path: A, name: "app", daveProjectId: "u1", role: "primary" }] }),
    );
    const plan: PlayPlan = {
      summary: "",
      jobs: [PLAN.jobs[1]!].map((j) => ({ ...j, dependsOn: [] })),
    };
    const { planHash } = ledger.setPlan(o.objectiveId, plan);
    ledger.authorize(
      o.objectiveId,
      grant("execute", {
        objectiveId: o.objectiveId,
        planHash,
        proposalRevision: o.source.revision,
        projects: [A],
      }),
      key,
    );
    const follow = {
      key: "api",
      project: B,
      title: "API",
      text: "x",
      dependsOn: [],
      criteria: [],
      parallelSafe: false,
    };
    expect(() => ledger.addFollowUpJob(o.objectiveId, follow)).toThrow(/request a scope change/);
    const { approval } = ledger.requestApproval({
      kind: "scope",
      objectiveId: o.objectiveId,
      channelId: "c1",
      sessionId: "captain",
      askId: "ask",
      project: B,
      action: { summary: "Also change the API", detail: "add /export to api" },
      why: "the app needs it",
      consequence: "a second repository changes",
      blocksDelivery: true,
      addProjects: [B],
    });
    const deny = {
      approvalId: approval.approvalId,
      actionHash: approval.actionHash,
      sessionId: "captain",
      decision: "approve",
    };
    expect(ledger.answerApproval(approval.approvalId, grant("decision", deny), key)).toMatchObject({
      error: "mismatch",
    });
    const scope = {
      objectiveId: o.objectiveId,
      approvalId: approval.approvalId,
      addProjects: [B],
      planHash,
    };
    expect(
      ledger.answerApproval(
        approval.approvalId,
        grant("scope", { ...scope, addProjects: [B, "/x"] }),
        key,
      ),
    ).toMatchObject({ error: "mismatch" });
    expect(ledger.answerApproval(approval.approvalId, grant("scope", scope), key)).toMatchObject({
      ok: true,
      value: { decision: "approve" },
    });
    expect(ledger.objective(o.objectiveId)?.authorizedProjects).toEqual([A, B]);
    expect(ledger.addFollowUpJob(o.objectiveId, follow).state).toBe("queued");
  });
});

describe("control", () => {
  it("cancel ends everything and lists live jobs to abort", () => {
    const ledger = open();
    const o = authorized(ledger);
    const j = ledger.claimNext()!;
    const res = ledger.control(
      o.objectiveId,
      grant("control", { objectiveId: o.objectiveId, action: "cancel" }),
      key,
    );
    expect(res).toMatchObject({
      ok: true,
      value: { objective: { state: "cancelled" }, abort: [j.jobId] },
    });
    expect(ledger.jobsOf(o.objectiveId).map((x) => x.state)).toEqual(["cancelled", "cancelled"]);
    expect(
      ledger.control(
        o.objectiveId,
        grant("control", { objectiveId: o.objectiveId, action: "cancel" }),
        key,
      ),
    ).toMatchObject({
      error: "not_pending",
    });
  });

  it("pause interrupts live jobs and stops claims; resume requeues without spending an attempt", () => {
    const ledger = open();
    const o = authorized(ledger);
    const j = ledger.claimNext()!;
    const paused = ledger.control(
      o.objectiveId,
      grant("control", { objectiveId: o.objectiveId, action: "pause" }),
      key,
    );
    expect(paused).toMatchObject({
      ok: true,
      value: { objective: { paused: true }, abort: [j.jobId] },
    });
    expect(ledger.job(j.jobId)).toMatchObject({ state: "interrupted", attempts: 0 });
    expect(ledger.claimNext()).toBeNull();
    const resumed = ledger.control(
      o.objectiveId,
      grant("control", { objectiveId: o.objectiveId, action: "resume" }),
      key,
    );
    expect(resumed).toMatchObject({ ok: true, value: { objective: { paused: false } } });
    expect(ledger.claimNext()).toMatchObject({ jobId: j.jobId, attempts: 1 });
  });
});

describe("durability", () => {
  it("replays the journal: same records, gapless event seqs across reopen", () => {
    const ledger = open();
    const o = authorized(ledger);
    ledger.claimNext();
    const seq = ledger.lastSeq;
    const reopened = open();
    expect(reopened.view(o.objectiveId)).toEqual(ledger.view(o.objectiveId));
    expect(reopened.lastSeq).toBe(seq);
    submitted(reopened, proposal({ revision: "4444444444444444" }));
    const seqs = reopened.events().events.map((e) => e.seq);
    expect(seqs).toEqual(Array.from({ length: seqs.length }, (_, i) => i + 1));
  });

  it("keeps consumed nonces across restarts", () => {
    const ledger = open();
    const o = submitted(ledger);
    const g = grant("control", { objectiveId: o.objectiveId, action: "cancel" });
    ledger.control(o.objectiveId, g, key);
    expect(open().control(o.objectiveId, g, key)).toMatchObject({ error: "replayed" });
  });

  it("compacts into an atomic snapshot and replays snapshot + journal", () => {
    const ledger = open({ compactEvery: 3 });
    const o = authorized(ledger);
    ledger.claimNext();
    expect(fs.existsSync(ledger.snapshotFile)).toBe(true);
    const reopened = open({ compactEvery: 3 });
    expect(reopened.view(o.objectiveId)).toEqual(ledger.view(o.objectiveId));
    expect(reopened.lastSeq).toBe(ledger.lastSeq);
  });

  it("survives a crash between snapshot and journal truncation (no double apply)", () => {
    const ledger = open();
    const o = authorized(ledger);
    const journal = fs.readFileSync(ledger.journalFile, "utf8");
    ledger.compact();
    fs.writeFileSync(ledger.journalFile, journal);
    const reopened = open();
    expect(reopened.view(o.objectiveId)).toEqual(ledger.view(o.objectiveId));
    expect(reopened.events().events).toHaveLength(ledger.events().events.length);
  });

  it("drops a torn last line and refuses a corrupt middle", () => {
    const ledger = open();
    const o = submitted(ledger);
    const seq = ledger.lastSeq;
    fs.appendFileSync(ledger.journalFile, '{"n":99,"seq":');
    const reopened = open();
    expect(reopened.lastSeq).toBe(seq);
    expect(reopened.objective(o.objectiveId)?.state).toBe("planning");
    expect(fs.readFileSync(ledger.journalFile, "utf8").endsWith("\n")).toBe(true);
    reopened.setPlan(o.objectiveId, PLAN); // appends cleanly after the truncation
    expect(open().objective(o.objectiveId)?.state).toBe("awaiting_approval");
    const lines = fs.readFileSync(ledger.journalFile, "utf8").split("\n");
    lines.splice(1, 0, "garbage");
    fs.writeFileSync(ledger.journalFile, lines.join("\n"));
    expect(() => open()).toThrow(/corrupt/);
  });

  it("restart recovery: live jobs and their objective become interrupted; nothing restarts until resumed", () => {
    const ledger = open();
    const o = authorized(ledger);
    const j = ledger.claimNext()!;
    ledger.attachJob(j.jobId, { worktree: "/wt/api", sessionPath: "/sessions/api.jsonl" });
    ledger.requestApproval({
      kind: "question",
      jobId: j.jobId,
      channelId: "c",
      sessionId: "s",
      askId: "a",
      project: B,
      action: { summary: "Which format?", detail: "csv or xlsx" },
      why: "",
      consequence: "",
      blocksDelivery: false,
    });
    const after = open();
    expect(after.recover()).toEqual({ objectives: [o.objectiveId], jobs: [j.jobId] });
    expect(after.job(j.jobId)).toMatchObject({
      state: "interrupted",
      attempts: 0,
      worktree: "/wt/api",
      sessionPath: "/sessions/api.jsonl",
    });
    expect(after.objective(o.objectiveId)?.state).toBe("interrupted");
    expect(after.approvals({ state: "pending" })).toHaveLength(0);
    expect(after.claimNext()).toBeNull();
    const res = after.control(
      o.objectiveId,
      grant("control", { objectiveId: o.objectiveId, action: "resume" }),
      key,
    );
    expect(res).toMatchObject({ ok: true, value: { objective: { state: "running" } } });
    expect(after.claimNext()?.jobId).toBe(j.jobId);
  });

  it("notifies subscribers after commit", () => {
    const ledger = open();
    const seen: string[] = [];
    const off = ledger.subscribe((e) => seen.push(`${e.seq}:${e.type}`));
    submitted(ledger);
    off();
    submitted(ledger, proposal({ revision: "5555555555555555" }));
    expect(seen).toEqual(["1:grant.accepted", "2:objective.created"]);
  });

  it("writes ledger files private to the user", () => {
    const ledger = open({ compactEvery: 1 });
    submitted(ledger);
    expectPrivateEntry(ledger.snapshotFile, expect);
    expectPrivateEntry(ledger.journalFile, expect);
    expectPrivateEntry(ledger.dir, expect, 0o700);
  });
});

describe("contract additions", () => {
  it("objective records carry planHash and evidenceHash = sha256(canonical evidence export)", () => {
    const ledger = open();
    const o = authorized(ledger);
    const rec = ledger.objective(o.objectiveId)!;
    expect(rec.planHash).toBe(planHashOf(PLAN));
    expect(rec.evidenceHash).toBeNull();
    const j = ledger.claimNext()!;
    ledger.attachJob(j.jobId, { worktree: "/wt", branch: "play/api" });
    ledger.setEvidence(j.jobId, EVIDENCE);
    ledger.finishJob(j.jobId, "completed");
    const exp = ledger.evidenceExport(o.objectiveId)!;
    expect(exp).toMatchObject({
      schema: "play.evidence/v1",
      source: { proposalId: "0123456789abcdef" },
    });
    expect(exp.jobs[0]).toMatchObject({
      jobId: j.jobId,
      state: "completed",
      headCommit: "b".repeat(40),
    });
    const hash = sha256Hex(canonicalJson(exp));
    expect(ledger.objective(o.objectiveId)?.evidenceHash).toBe(hash);
    expect(ledger.objectives()[0]?.evidenceHash).toBe(hash);
    expect(ledger.view(o.objectiveId)?.evidenceHash).toBe(hash);
    expect(open().objective(o.objectiveId)?.evidenceHash).toBe(hash);
  });

  it("verifies a captain-message control grant bound to the exact text", () => {
    const ledger = open();
    const text = "Please also update the README";
    const subject = { channelId: "ch1", action: "message", textHash: sha256Hex(text) };
    expect(
      ledger.authorizeMessage("ch1", `${text}!`, grant("control", subject), key),
    ).toMatchObject({ error: "mismatch" });
    expect(ledger.authorizeMessage("ch2", text, grant("control", subject), key)).toMatchObject({
      error: "mismatch",
    });
    expect(
      ledger.authorizeMessage("ch1", text, grant("control", { ...subject, action: "cancel" }), key),
    ).toMatchObject({
      error: "mismatch",
    });
    const g = grant("control", subject);
    expect(ledger.authorizeMessage("ch1", text, g, key)).toEqual({
      ok: true,
      value: { channelId: "ch1", via: "phone" },
    });
    expect(ledger.authorizeMessage("ch1", text, g, key)).toMatchObject({ error: "replayed" });
  });
});

describe("cross-project recovery boundaries", () => {
  it("denies a second possible delivery and honors a refusal in a new session without blocking another project", () => {
    const l = open({ globalConcurrency: 1 });
    const { objectiveId } = authorized(l, {
      summary: "",
      jobs: [PLAN.jobs[0]!, { ...PLAN.jobs[1]!, dependsOn: [] }],
    });
    const sending = l.claimNext()!;
    const ask = {
      jobId: sending.jobId,
      kind: "risky" as const,
      project: B,
      sessionId: "old",
      channelId: "ch",
      askId: "ask",
      riskClass: "external",
      action: { summary: "email", detail: "send export" },
      why: "",
      consequence: "",
      blocksDelivery: true,
    };
    for (const [riskClass, decision] of [
      ["push", "deny"],
      ["external", "approve"],
    ] as const) {
      const req = l.requestApproval({ ...ask, riskClass }).approval;
      expect(
        l.answerApproval(
          req.approvalId,
          grant("decision", {
            approvalId: req.approvalId,
            actionHash: req.actionHash,
            sessionId: req.sessionId,
            decision,
          }),
          key,
        ).ok,
      ).toBe(true);
    }
    const after = open({ globalConcurrency: 1 });
    after.recover();
    expect(() => after.requestApproval(ask)).toThrow(/current job run/);
    const other = after.claimNext()!;
    expect(other.project).toBe(A);
    expect(
      after.control(objectiveId, grant("control", { objectiveId, action: "resume" }), key).ok,
    ).toBe(true);
    after.finishJob(other.jobId, "failed", "sample missing");
    expect(after.claimNext()?.jobId).toBe(sending.jobId);
    after.attachJob(sending.jobId, { sessionId: "new" });
    expect(() => after.requestApproval(ask)).toThrow(/current job run/);
    for (const riskClass of ["external", "push"]) {
      expect(after.requestApproval({ ...ask, sessionId: "new", riskClass })).toMatchObject({
        autoDenied: true,
      });
    }
    expect(after.approvals({ state: "pending" })).toHaveLength(0);
    after.finishJob(sending.jobId, "failed", "delivery uncertain");
    const last = open();
    last.recover();
    expect(last.claimNext()).toBeNull();
    expect(last.jobsOf(objectiveId).map((j) => j.error)).toEqual([
      "delivery uncertain",
      "sample missing",
    ]);
  });

  it("resumes an authorized dependency between attempts without replaying the completed job", () => {
    const ledger = open();
    const { objectiveId } = authorized(ledger);
    const first = ledger.claimNext()!;
    ledger.attachJob(first.jobId, { worktree: "/wt", branch: "api" });
    ledger.finishJob(first.jobId, "completed", undefined, EVIDENCE);
    const after = open();
    expect(after.recover().jobs).toEqual([]);
    expect(after.claimNext()?.key).toBe("app");
    expect(after.claimNext()).toBeNull();
    expect(after.jobsOf(objectiveId)[0]).toEqual(ledger.job(first.jobId));
  });
});
