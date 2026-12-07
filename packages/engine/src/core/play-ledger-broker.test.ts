import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PlayProposal } from "@prestyj/protocol";
import type { PlayApprovalBroker } from "./play-approvals.js";
import { PlayLedger } from "./play-ledger.js";
import { createLedgerApprovalBroker, type PlayLedgerRiskyAsk } from "./play-ledger-broker.js";
import { mintGrant, pairOperator } from "./play-ledger-grants.js";

let tmp: string;
let playDir: string;
let key: string;
let now: Date;
const A = "/repos/app";

function proposal(): PlayProposal {
  return {
    schema: "dave.objective-proposal/v1",
    proposalId: "0123456789abcdef",
    revision: "fedcba9876543210",
    idempotencyKey: "dave:0123456789abcdef:fedcba9876543210",
    title: "T",
    outcome: "O",
    basis: "confirmed",
    executable: true,
    targets: [{ path: A, name: "app", daveProjectId: "u1", role: "primary" }],
    definitionOfDone: [],
    acceptanceCriteria: [],
    context: "",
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
    sourceRefs: [],
    targetItemIds: [],
    updatedAt: "2026-12-07T09:00:00.000Z",
  };
}

function running(ledger: PlayLedger) {
  const g = (kind: "plan" | "execute", subject: Record<string, unknown>) =>
    mintGrant(key, { kind, subject, now });
  const p = proposal();
  const sub = ledger.submit(
    p,
    g("plan", { idempotencyKey: p.idempotencyKey, proposalRevision: p.revision }),
    key,
  );
  if (!sub.ok) throw new Error(sub.error);
  const o = sub.value.objective;
  const { planHash } = ledger.setPlan(o.objectiveId, {
    summary: "",
    jobs: [
      {
        key: "a",
        project: A,
        title: "A",
        text: "x",
        dependsOn: [],
        criteria: [],
        parallelSafe: false,
      },
    ],
  });
  ledger.authorize(
    o.objectiveId,
    g("execute", {
      objectiveId: o.objectiveId,
      planHash,
      proposalRevision: p.revision,
      projects: [A],
    }),
    key,
  );
  return ledger.claimNext()!;
}

function ask(
  jobId: string,
  objectiveId: string,
  over: Partial<PlayLedgerRiskyAsk> = {},
): PlayLedgerRiskyAsk {
  return {
    objectiveId,
    jobId,
    channelId: "c1",
    sessionId: "s1",
    project: A,
    riskClass: "push",
    summary: "git push",
    detail: "git push origin play/x/a",
    why: "share the branch",
    consequence: "public branch",
    blocksDelivery: true,
    ...over,
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ez-play-broker-"));
  playDir = path.join(tmp, "play");
  key = pairOperator(playDir, false) as string;
  now = new Date();
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("ledger approval broker", () => {
  it("persists the request, blocks the job, and resolves on a matching decision grant", async () => {
    const ledger = PlayLedger.open({ playDir, now: () => now });
    const job = running(ledger);
    const broker = createLedgerApprovalBroker(ledger);
    // Drop-in for the gate's broker interface.
    const asGate: PlayApprovalBroker = broker;
    expect(asGate.deniedClasses(job.jobId)).toEqual([]);
    const outcome = broker.requestRisky(ask(job.jobId, job.objectiveId));
    const [pending] = broker.list("pending");
    expect(pending).toMatchObject({ kind: "risky", riskClass: "push", jobId: job.jobId });
    expect(ledger.events().events.some((e) => e.type === "approval.requested")).toBe(true);
    expect(ledger.job(job.jobId)?.state).toBe("blocked");
    // Durable: a fresh ledger instance sees it.
    expect(PlayLedger.open({ playDir }).approvals({ state: "pending" })).toHaveLength(1);
    const res = broker.answer(
      pending!.approvalId,
      mintGrant(key, {
        kind: "decision",
        subject: {
          approvalId: pending!.approvalId,
          actionHash: pending!.actionHash,
          sessionId: "s1",
          decision: "approve",
        },
        now,
      }),
      key,
    );
    expect(res.ok).toBe(true);
    await expect(outcome).resolves.toBe("approved");
    expect(ledger.job(job.jobId)?.state).toBe("running");
    broker.close();
  });

  it("persists denials: the same class is denied at once, also after a restart", async () => {
    const ledger = PlayLedger.open({ playDir, now: () => now });
    const job = running(ledger);
    const broker = createLedgerApprovalBroker(ledger);
    const outcome = broker.requestRisky(ask(job.jobId, job.objectiveId));
    const [p] = broker.list("pending");
    broker.answer(
      p!.approvalId,
      mintGrant(key, {
        kind: "decision",
        subject: {
          approvalId: p!.approvalId,
          actionHash: p!.actionHash,
          sessionId: "s1",
          decision: "deny",
        },
        now,
      }),
      key,
    );
    await expect(outcome).resolves.toBe("denied");
    expect(broker.deniedClasses(job.jobId)).toEqual(["push"]);
    broker.close();
    const again = createLedgerApprovalBroker(PlayLedger.open({ playDir }));
    expect(again.deniedClasses(job.jobId)).toEqual(["push"]);
    await expect(
      again.requestRisky(ask(job.jobId, job.objectiveId, { detail: "git push -f" })),
    ).resolves.toBe("denied");
    again.close();
  });

  it("expires at expiresAt (= denial)", async () => {
    const ledger = PlayLedger.open({ playDir, now: () => now, limits: { approvalTtlMs: 30 } });
    const job = running(ledger);
    const broker = createLedgerApprovalBroker(ledger, { maxTimerMs: 10 });
    const outcome = broker.requestRisky(ask(job.jobId, job.objectiveId));
    now = new Date(now.getTime() + 60_000);
    await expect(outcome).resolves.toBe("expired");
    expect(broker.deniedClasses(job.jobId)).toEqual(["push"]);
    broker.close();
  });

  it("cancels on abort and on objective control; unknown jobs are denied", async () => {
    const ledger = PlayLedger.open({ playDir, now: () => now });
    const job = running(ledger);
    const broker = createLedgerApprovalBroker(ledger);
    const ctl = new AbortController();
    const outcome = broker.requestRisky(ask(job.jobId, job.objectiveId), ctl.signal);
    ctl.abort();
    await expect(outcome).resolves.toBe("cancelled");
    expect(ledger.approvals()[0]?.state).toBe("cancelled");
    expect(broker.deniedClasses(job.jobId)).toEqual([]);
    const second = broker.requestRisky(ask(job.jobId, job.objectiveId, { riskClass: "merge" }));
    await flush();
    expect(broker.cancelJob(job.jobId)).toBe(1);
    await expect(second).resolves.toBe("cancelled");
    await expect(broker.requestRisky(ask("pj_nope", job.objectiveId))).resolves.toBe("denied");
    broker.close();
  });
});
