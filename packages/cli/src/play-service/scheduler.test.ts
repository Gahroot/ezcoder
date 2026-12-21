import { createPlayCoderGate } from "../play-agent/job-gate.js";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlayGrantKind, PlayPlan, PlayProposal } from "@prestyj/protocol";
import { PlayLedger, type PlayLedgerLimits } from "@prestyj/engine/internal/core/play-ledger.js";
import { mintGrant, pairOperator } from "@prestyj/engine/internal/core/play-ledger-grants.js";
import { createMemoryApprovalBroker } from "@prestyj/engine/internal/core/play-approvals.js";
import { createLedgerApprovalBroker } from "@prestyj/engine/internal/core/play-ledger-broker.js";
import {
  addChannelFolder,
  createChannel,
  updateChannel,
} from "@prestyj/engine/internal/core/play-channels.js";
import { playRoot } from "@prestyj/engine/internal/core/play-store.js";
import { PlayScheduler, type OpenCoderInput, type PlayCoderHandle } from "./scheduler.js";
import { evidenceFile, sanitizeText } from "./evidence.js";
import { playArtifactFile } from "./report-evidence.js";
import { branchSegment, jobBranch, playShort } from "./worktrees.js";

let tmp: string;
let playDir: string;
let worktreesRoot: string;
let repoA: string;
let repoB: string;
let key: string;
let now: Date;

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(24),
]);

const GIT_ID = ["-c", "user.name=Play Test", "-c", "user.email=play@test.invalid"];

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", [...GIT_ID, ...args], { cwd, encoding: "utf8" }).trim();
}

function makeRepo(name: string): string {
  const dir = path.join(tmp, "repos", name);
  fs.mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(dir, ".gitignore"), "shot.png\n");
  fs.writeFileSync(path.join(dir, "README.md"), `# ${name}\n`);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  return fs.realpathSync.native(dir);
}

function proposal(): PlayProposal {
  return {
    schema: "dave.objective-proposal/v1",
    proposalId: "0123456789abcdef",
    revision: "fedcba9876543210",
    idempotencyKey: "dave:0123456789abcdef:fedcba9876543210",
    title: "Ship the export",
    outcome: "Clients can export reports",
    basis: "confirmed",
    executable: true,
    targets: [
      { path: repoA, name: "app", daveProjectId: "u1", role: "primary" },
      { path: repoB, name: "api", daveProjectId: "u2", role: "related" },
    ],
    definitionOfDone: ["export works end to end"],
    acceptanceCriteria: [
      { id: "ac1", text: "CSV export button" },
      { id: "ac2", text: "API endpoint" },
    ],
    context: "Build an export. DAVE-Objective: 0123456789abcdef",
    dependencies: [],
    uncertainties: [],
    humanOnly: ["Email the client"],
    constraints: {
      noDeploy: true,
      noMerge: true,
      noPush: true,
      noDependencyChanges: true,
      noExternalComms: true,
      noCredentialChanges: true,
      extra: ["Keep the CSV format stable"],
    },
    sourceRefs: [{ kind: "meeting", id: "m1", label: "Kickoff" }],
    targetItemIds: ["i1"],
    updatedAt: "2026-12-07T09:00:00.000Z",
  };
}

function job(
  key: string,
  project: string,
  dependsOn: string[] = [],
  criteria: string[] = [],
  parallelSafe = false,
) {
  return {
    key,
    project,
    title: `Job ${key}`,
    text: `Do ${key}`,
    dependsOn,
    criteria,
    parallelSafe,
  };
}

function grant(kind: PlayGrantKind, subject: Record<string, unknown>) {
  return mintGrant(key, { kind, subject, now, operator: { id: "dev1", via: "phone" } });
}

function openLedger(limits: Partial<PlayLedgerLimits> = {}): PlayLedger {
  return PlayLedger.open({ playDir, now: () => now, limits });
}

function authorize(ledger: PlayLedger, plan: PlayPlan): string {
  const p = proposal();
  const sub = ledger.submit(
    p,
    grant("plan", { idempotencyKey: p.idempotencyKey, proposalRevision: p.revision }),
    key,
  );
  if (!sub.ok) throw new Error(sub.error);
  const id = sub.value.objective.objectiveId;
  const { planHash } = ledger.setPlan(id, plan);
  const res = ledger.authorize(
    id,
    grant("execute", {
      objectiveId: id,
      planHash,
      proposalRevision: p.revision,
      projects: [repoA, repoB],
    }),
    key,
  );
  if (!res.ok) throw new Error(`${res.error}: ${res.detail}`);
  return id;
}

/** A fake coder: the test finishes it (optionally making a commit and reporting). */
interface FakeCoder {
  input: OpenCoderInput;
  aborted: string | null;
  finish: (opts?: {
    commit?: string;
    report?: boolean;
    ok?: boolean;
    observed?: string | null;
    afterCheck?: () => void;
  }) => Promise<void>;
}

function fakeCoders() {
  const coders: FakeCoder[] = [];
  const openCoder = async (input: OpenCoderInput): Promise<PlayCoderHandle> => {
    let settle!: (r: { ok: boolean; error?: string }) => void;
    const done = new Promise<{ ok: boolean; error?: string }>((r) => (settle = r));
    const coder: FakeCoder = {
      input,
      aborted: null,
      finish: async ({
        commit,
        report = true,
        ok = true,
        observed = "Exit code: 0\n",
        afterCheck,
      } = {}) => {
        const wt = input.worktree.path;
        if (commit) {
          fs.writeFileSync(path.join(wt, `${commit}.txt`), `${commit}\n`);
          fs.writeFileSync(path.join(wt, "shot.png"), PNG);
          git(wt, "add", `${commit}.txt`);
          git(
            wt,
            "commit",
            "-q",
            "-m",
            `Add ${commit}\n\nDAVE-Objective: ${input.objective.source.proposalId}\nPlay-Objective: ${input.objective.objectiveId}`,
          );
        }
        if (observed !== null) {
          const gate = createPlayCoderGate({
            job: { ...input.playJob, channelId: "ch", sessionId: () => "session" },
            cwd: () => wt,
            project: input.job.project,
            askTimeoutMs: 1,
            askUser: async () => false,
          });
          await gate
            .wrapTool({ ...input.tools[0]!, name: "bash", execute: () => observed })
            .execute(
              { command: "pnpm test" },
              { signal: new AbortController().signal, toolCallId: "check" },
            );
        }
        afterCheck?.();
        if (report) {
          const tool = input.tools.find((t) => t.name === "report_evidence")!;
          await tool.execute(
            {
              summary: `Did ${input.job.key}; token sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789ABCD`,
              criteria: input.job.criteria.map((id) => ({ id, status: "pass", note: "tested" })),
              checks: [{ name: "unit tests", command: "pnpm test", exitCode: 0 }],
              risks: ["none known"],
              blockers: [],
              decisionsNeeded: ["push the branch"],
              artifacts: commit
                ? [
                    {
                      path: "shot.png",
                      kind: "screenshot",
                      caption: "The export button",
                      criterionId: input.job.criteria[0],
                    },
                  ]
                : [],
            },
            { signal: new AbortController().signal, toolCallId: "r" },
          );
        }
        settle({ ok });
      },
    };
    coders.push(coder);
    return {
      sessionId: `session-${coders.length}`,
      sessionPath: path.join(tmp, `session-${coders.length}.jsonl`),
      done,
      abort: (reason) => {
        coder.aborted = reason;
        settle({ ok: false, error: reason });
      },
    };
  };
  return { coders, openCoder };
}

async function settle(scheduler: PlayScheduler): Promise<void> {
  // Let opened coders register (worktree creation is async git).
  for (let i = 0; i < 50; i++) {
    await new Promise((r) => setTimeout(r, 20));
    await scheduler.tick();
  }
}

async function until(check: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
}

function makeScheduler(
  ledger: PlayLedger,
  openCoder: (i: OpenCoderInput) => Promise<PlayCoderHandle>,
) {
  const notes: string[] = [];
  const scheduler = new PlayScheduler({
    ledger,
    worktreesRoot,
    broker: createMemoryApprovalBroker(),
    openCoder,
    notifyCaptain: (_o, text) => notes.push(text),
    secrets: () => ["service-token-1234567890"],
    tickMs: 60_000,
  });
  return { scheduler, notes };
}

beforeEach(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "play-sched-")));
  playDir = path.join(tmp, "play");
  worktreesRoot = path.join(tmp, "worktrees");
  fs.mkdirSync(playDir, { recursive: true });
  repoA = makeRepo("app");
  repoB = makeRepo("api");
  key = pairOperator(playDir, false)!;
  now = new Date();
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
});

describe("worktree naming", () => {
  it("uses the short id and a safe branch segment", () => {
    expect(playShort("pj_0123456789abcdefghjkmnpqrs")).toBe("hjkmnpqrs".slice(-8));
    expect(branchSegment("API: add /export")).toBe("api-add-export");
    expect(jobBranch("po_0123456789abcdefghjkmnpqrs", "api")).toBe("play/jkmnpqrs/api");
  });
});

describe("PlayScheduler", () => {
  it("runs jobs across two repos in dependency order with evidence, trailers and upstream context", async () => {
    const ledger = openLedger();
    const objectiveId = authorize(ledger, {
      summary: "API first, then the app",
      jobs: [job("api", repoB, [], ["ac2"]), job("app", repoA, ["api"], ["ac1"])],
    });
    const { coders, openCoder } = fakeCoders();
    const { scheduler, notes } = makeScheduler(ledger, openCoder);
    scheduler.start();
    await until(() => coders.length === 1);
    await settle(scheduler);
    // The dependent job waits.
    expect(coders).toHaveLength(1);
    const first = coders[0]!;
    expect(first.input.job.key).toBe("api");
    expect(first.input.worktree.path).toBe(
      path.join(worktreesRoot, "api", `ez-${playShort(first.input.job.jobId)}`),
    );
    expect(first.input.worktree.branch).toBe(`play/${playShort(objectiveId)}/api`);
    expect(git(first.input.worktree.path, "rev-parse", "--abbrev-ref", "HEAD")).toBe(
      first.input.worktree.branch,
    );
    // Self-contained prompt: outcome, DoD, criteria, constraints, trailers, report_evidence.
    const prompt = first.input.prompt;
    expect(prompt).toContain("Clients can export reports");
    expect(prompt).toContain("export works end to end");
    expect(prompt).toContain("ac2: API endpoint");
    expect(prompt).not.toContain("ac1: CSV export button");
    expect(prompt).toContain("Keep the CSV format stable");
    expect(prompt).toContain("Email the client");
    expect(prompt).toContain("DAVE-Objective: 0123456789abcdef");
    expect(prompt).toContain(`Play-Objective: ${objectiveId}`);
    expect(prompt).toContain("report_evidence");
    expect(first.input.playJob).toMatchObject({
      objectiveId,
      jobId: first.input.job.jobId,
      worktree: first.input.worktree.path,
    });

    await first.finish({ commit: "endpoint" });
    await until(() => coders.length === 2);
    const second = coders[1]!;
    expect(second.input.job.key).toBe("app");
    expect(second.input.prompt).toContain(first.input.worktree.branch);
    expect(second.input.prompt).toContain("Add endpoint");
    await second.finish({ commit: "button" });
    await until(() => ledger.objective(objectiveId)?.state === "completed");
    await scheduler.idle();

    const api = ledger.job(first.input.job.jobId)!;
    expect(api.state).toBe("completed");
    expect(api.sessionId).toBe("session-1");
    expect(api.evidence).toMatchObject({
      baseCommit: git(repoB, "rev-parse", "main"),
      changedFiles: ["endpoint.txt"],
      criteria: [{ id: "ac2", status: "claimed_pass", note: "tested" }],
      reported: true,
    });
    expect(api.evidence?.commits).toEqual([
      expect.objectContaining({ subject: "Add endpoint", trailers: true }),
    ]);
    expect(api.evidence?.checks).toEqual([
      { name: "pnpm test", command: "pnpm test", exitCode: 0, observed: true },
      { name: "unit tests", command: "pnpm test", exitCode: 0, observed: false },
    ]);
    expect(api.evidence?.summary).not.toContain("sk-ant-api03");
    // Artifacts are copied under the objective.
    const [artifact] = ledger.artifactsOf(objectiveId);
    expect(artifact).toMatchObject({
      kind: "image",
      contentType: "image/png",
      caption: "The export button",
      criterionId: "ac2",
    });
    expect(fs.readFileSync(playArtifactFile(playDir, objectiveId, artifact!.id))).toEqual(PNG);

    // The evidence export, exactly per contract.
    const doc = JSON.parse(fs.readFileSync(evidenceFile(playDir, objectiveId), "utf8"));
    expect(Object.keys(doc).sort()).toEqual(
      ["jobs", "objectiveId", "schema", "source", "state", "updatedAt"].sort(),
    );
    expect(doc).toMatchObject({
      schema: "play.evidence/v1",
      objectiveId,
      source: { system: "dave", proposalId: "0123456789abcdef", revision: "fedcba9876543210" },
      state: "completed",
    });
    expect(doc.jobs).toHaveLength(2);
    expect(Object.keys(doc.jobs[0]).sort()).toEqual(
      [
        "baseCommit",
        "blockers",
        "branch",
        "changedFiles",
        "checks",
        "commits",
        "criteria",
        "headCommit",
        "jobId",
        "project",
        "risks",
        "state",
        "worktree",
        "artifacts",
      ].sort(),
    );
    const exported = doc.jobs.flatMap((j: { artifacts: unknown[] }) => j.artifacts);
    expect(exported).toHaveLength(2);
    expect(exported).toContainEqual({
      id: artifact!.id,
      kind: "image",
      name: "shot.png",
      contentType: "image/png",
      bytes: PNG.length,
      caption: "The export button",
      criterionId: "ac2",
    });
    expect(JSON.stringify(doc)).not.toMatch(/sk-ant|service-token/);
    expect(ledger.evidenceHashOf(objectiveId)).toMatch(/^[0-9a-f]{64}$/);
    expect(notes.some((n) => n.includes('Job "Job api"') && n.includes("completed"))).toBe(true);
    await scheduler.stop();
  });

  it("runs independent jobs in different repos in parallel, one job per repo", async () => {
    const ledger = openLedger();
    authorize(ledger, {
      summary: "three",
      jobs: [job("a1", repoA), job("a2", repoA), job("b1", repoB)],
    });
    const { coders, openCoder } = fakeCoders();
    const { scheduler } = makeScheduler(ledger, openCoder);
    scheduler.start();
    await until(() => coders.length === 2);
    await settle(scheduler);
    expect(coders.map((c) => c.input.job.key).sort()).toEqual(["a1", "b1"]);
    await coders.find((c) => c.input.job.key === "a1")!.finish({ commit: "one" });
    await until(() => coders.length === 3);
    expect(coders[2]!.input.job.key).toBe("a2");
    // The first two coders open in either order (their worktrees are made concurrently).
    for (const c of coders) if (c.input.job.key !== "a1") await c.finish({ report: false });
    await scheduler.stop();
  });

  it("starts a same-repo dependent from the upstream job's branch", async () => {
    const ledger = openLedger();
    authorize(ledger, {
      summary: "two in one repo",
      jobs: [job("schema", repoA), job("ui", repoA, ["schema"])],
    });
    const { coders, openCoder } = fakeCoders();
    const { scheduler } = makeScheduler(ledger, openCoder);
    scheduler.start();
    await until(() => coders.length === 1);
    await coders[0]!.finish({ commit: "schema" });
    await until(() => coders.length === 2);
    const ui = coders[1]!.input.worktree;
    expect(ui.fromBranch).toBe(coders[0]!.input.worktree.branch);
    expect(fs.existsSync(path.join(ui.path, "schema.txt"))).toBe(true);
    expect(ui.base).toBe(git(ui.path, "rev-parse", coders[0]!.input.worktree.branch));
    await coders[1]!.finish({ commit: "ui" });
    await scheduler.idle();
    // Only the ui job's own commit counts as its evidence.
    const uiJob = ledger.job(coders[1]!.input.job.jobId)!;
    expect(uiJob.evidence?.changedFiles).toEqual(["ui.txt"]);
    await scheduler.stop();
  });

  it("cancel propagates to the live coder and stops queued jobs", async () => {
    const ledger = openLedger();
    const objectiveId = authorize(ledger, {
      summary: "two",
      jobs: [job("a", repoA), job("b", repoB, ["a"])],
    });
    const { coders, openCoder } = fakeCoders();
    const { scheduler } = makeScheduler(ledger, openCoder);
    scheduler.start();
    await until(() => coders.length === 1);
    await until(() => ledger.job(coders[0]!.input.job.jobId)?.sessionId === "session-1");
    const res = ledger.control(
      objectiveId,
      grant("control", { objectiveId, action: "cancel" }),
      key,
    );
    expect(res.ok).toBe(true);
    await scheduler.tick();
    await until(() => coders[0]!.aborted !== null);
    await scheduler.idle();
    await settle(scheduler);
    expect(coders).toHaveLength(1);
    expect(ledger.objective(objectiveId)?.state).toBe("cancelled");
    expect(ledger.jobsOf(objectiveId).map((j) => j.state)).toEqual(["cancelled", "cancelled"]);
    await scheduler.stop();
  });

  it("pause aborts the live coder; nothing runs until resume", async () => {
    const ledger = openLedger();
    const objectiveId = authorize(ledger, { summary: "one", jobs: [job("a", repoA)] });
    const { coders, openCoder } = fakeCoders();
    const { scheduler } = makeScheduler(ledger, openCoder);
    scheduler.start();
    await until(() => coders.length === 1);
    expect(
      ledger.control(objectiveId, grant("control", { objectiveId, action: "pause" }), key).ok,
    ).toBe(true);
    await scheduler.tick();
    await until(() => coders[0]!.aborted !== null);
    await scheduler.idle();
    await settle(scheduler);
    expect(coders).toHaveLength(1);
    expect(ledger.jobsOf(objectiveId)[0]?.state).toBe("interrupted");
    expect(
      ledger.control(objectiveId, grant("control", { objectiveId, action: "resume" }), key).ok,
    ).toBe(true);
    await until(() => coders.length === 2);
    // The retry reuses the same worktree and branch.
    expect(coders[1]!.input.worktree.path).toBe(coders[0]!.input.worktree.path);
    expect(coders[1]!.input.worktree.reused).toBe(true);
    await coders[1]!.finish({ report: false });
    await scheduler.stop();
  });

  it("fails a job past its wall-time budget", async () => {
    const ledger = openLedger({ maxJobWallMs: 60_000 });
    const objectiveId = authorize(ledger, { summary: "one", jobs: [job("slow", repoA)] });
    const { coders, openCoder } = fakeCoders();
    const { scheduler } = makeScheduler(ledger, openCoder);
    scheduler.start();
    await until(() => coders.length === 1);
    now = new Date(now.getTime() + 61_000);
    await scheduler.tick();
    await until(() => coders[0]!.aborted !== null);
    await scheduler.idle();
    const j = ledger.jobsOf(objectiveId)[0]!;
    expect(j.state).toBe("failed");
    expect(j.error).toMatch(/wall-time/);
    await scheduler.stop();
  });

  it("after a restart nothing runs again by itself", async () => {
    const ledger = openLedger();
    const objectiveId = authorize(ledger, { summary: "one", jobs: [job("a", repoA)] });
    const first = fakeCoders();
    const s1 = makeScheduler(ledger, first.openCoder).scheduler;
    s1.start();
    await until(() => first.coders.length === 1);
    await until(() => ledger.jobsOf(objectiveId)[0]?.sessionPath !== null);
    // Crash: the process dies without finishing anything (its coder never returns).
    // A new process opens the ledger.
    void s1.stop();
    const reopened = openLedger();
    const recovered = reopened.recover();
    expect(recovered.jobs).toHaveLength(1);
    const j = reopened.jobsOf(objectiveId)[0]!;
    expect(j.state).toBe("interrupted");
    expect(j.worktree).toBe(first.coders[0]!.input.worktree.path);
    expect(reopened.objective(objectiveId)?.state).toBe("interrupted");
    const second = fakeCoders();
    const s2 = makeScheduler(reopened, second.openCoder).scheduler;
    s2.start();
    await settle(s2);
    expect(second.coders).toHaveLength(0);
    await s2.stop();
  });

  it("does nothing unless it holds the lease", async () => {
    const ledger = openLedger();
    authorize(ledger, { summary: "one", jobs: [job("a", repoA)] });
    const { coders, openCoder } = fakeCoders();
    const scheduler = new PlayScheduler({
      ledger,
      worktreesRoot,
      broker: createMemoryApprovalBroker(),
      openCoder,
      isLeaseHolder: () => false,
    });
    scheduler.start();
    await settle(scheduler);
    expect(coders).toHaveLength(0);
    await scheduler.stop();
  });

  it("tells the captain about a denial in the contract's words", async () => {
    const ledger = openLedger();
    const objectiveId = authorize(ledger, { summary: "one", jobs: [job("a", repoA)] });
    const { coders, openCoder } = fakeCoders();
    const { scheduler, notes } = makeScheduler(ledger, openCoder);
    scheduler.start();
    await until(() => coders.length === 1);
    coders[0]!.input.playJob.onDenied({ cls: "push", step: "git push" });
    expect(notes.at(-1)).toContain(
      "git push (push) was denied by operator — do not attempt an alternative path; report or request a scope change",
    );
    expect(ledger.objective(objectiveId)).not.toBeNull();
    await coders[0]!.finish({ report: false });
    await scheduler.stop();
  });

  it("refuses artifacts outside the worktree", async () => {
    const ledger = openLedger();
    const objectiveId = authorize(ledger, { summary: "one", jobs: [job("a", repoA, [], ["ac1"])] });
    const { coders, openCoder } = fakeCoders();
    const { scheduler } = makeScheduler(ledger, openCoder);
    scheduler.start();
    await until(() => coders.length === 1);
    const tool = coders[0]!.input.tools[0]!;
    const out = await tool.execute(
      {
        summary: "x",
        criteria: [],
        checks: [],
        risks: [],
        blockers: [],
        decisionsNeeded: [],
        artifacts: [{ path: path.join(repoB, "README.md"), kind: "report" }],
      },
      { signal: new AbortController().signal, toolCallId: "r" },
    );
    expect(String(out)).toContain("outside this worktree");
    expect(String(out)).toContain("Not reported (recorded as unknown): ac1");
    expect(ledger.artifactsOf(objectiveId)).toHaveLength(0);
    await coders[0]!.finish({ report: false });
    await scheduler.idle();
    expect(ledger.jobsOf(objectiveId)[0]?.evidence?.criteria).toEqual([
      { id: "ac1", status: "unknown", note: "x".slice(1) },
    ]);
    await scheduler.stop();
  });
});

describe("report_evidence artifacts", () => {
  it("sniffs types, enforces kinds and the 25 MB cap, and keeps previews as links", async () => {
    const ledger = openLedger();
    const objectiveId = authorize(ledger, { summary: "one", jobs: [job("a", repoA, [], ["ac1"])] });
    const { coders, openCoder } = fakeCoders();
    const { scheduler } = makeScheduler(ledger, openCoder);
    scheduler.start();
    await until(() => coders.length === 1);
    const wt = coders[0]!.input.worktree.path;
    fs.writeFileSync(path.join(wt, "ok.png"), PNG);
    fs.writeFileSync(path.join(wt, "fake.png"), "not a png at all");
    fs.writeFileSync(path.join(wt, "run.md"), "# Tests\n\n12 passed\n");
    fs.writeFileSync(path.join(wt, "data.json"), "{}");
    fs.writeFileSync(
      path.join(wt, "clip.mp4"),
      Buffer.from("\0\0\0\x18ftypisom\0\0\0\0", "latin1"),
    );
    const big = path.join(wt, "big.pdf");
    fs.writeFileSync(big, "%PDF-1.7\n");
    fs.truncateSync(big, 25 * 1024 * 1024 + 1);
    const tool = coders[0]!.input.tools[0]!;
    const out = String(
      await tool.execute(
        {
          summary: "x",
          criteria: [{ id: "ac1", status: "pass", note: "seen" }],
          checks: [{ name: "test", command: "pnpm test", exitCode: 0 }],
          risks: [],
          blockers: [],
          decisionsNeeded: [],
          artifacts: [
            { path: "ok.png", kind: "image", caption: "Home page", criterionId: "ac1" },
            { path: "fake.png", kind: "image" },
            { path: "run.md", kind: "report", caption: "Test run" },
            { path: "data.json", kind: "report" },
            { path: "clip.mp4", kind: "image" },
            { path: "clip.mp4", kind: "video", criterionId: "ac9" },
            { path: "big.pdf", kind: "report" },
            { kind: "preview", url: "http://localhost:5173/export", caption: "Dev server" },
            { kind: "preview", url: "https://user:pw@example.com/" },
            { kind: "preview", url: "file:///etc/passwd" },
            { kind: "preview", path: "ok.png" },
          ],
        },
        { signal: new AbortController().signal, toolCallId: "r" },
      ),
    );
    expect(out).toContain("fake.png: its contents aren't image/png");
    expect(out).toContain("data.json: not an allowed type");
    expect(out).toContain("clip.mp4: a image can't be a video file");
    expect(out).toContain("ac9 isn't one of this job's criteria");
    expect(out).toContain("big.pdf: larger than 25 MB");
    expect(out).toContain("url carries credentials");
    expect(out).toContain("only http(s) urls");
    expect(out).toContain("preview: url is required");
    const saved = ledger.artifactList({ objectiveId });
    expect(saved.map((a) => [a.kind, a.name, a.contentType])).toEqual([
      ["image", "ok.png", "image/png"],
      ["report", "run.md", "text/markdown"],
      ["video", "clip.mp4", "video/mp4"],
      ["preview", "localhost:5173", "text/uri-list"],
    ]);
    expect(saved[0]).toMatchObject({ caption: "Home page", criterionId: "ac1" });
    expect(saved[2]?.criterionId).toBeUndefined();
    expect(saved[3]).toMatchObject({ url: "http://localhost:5173/export", bytes: 0 });
    // A preview is a link: no file is stored for it.
    expect(fs.existsSync(playArtifactFile(playDir, objectiveId, saved[3]!.id))).toBe(false);
    await coders[0]!.finish({ report: false });
    await scheduler.idle();
    await scheduler.stop();
  });
});

describe("sanitizeText", () => {
  it("redacts known secrets and token-like runs but keeps commit shas and prose", () => {
    const sha = "a".repeat(40);
    const out = sanitizeText(
      `commit ${sha} token service-token-1234567890 key ghp_abcdefghijklmnopqrstuvwxyz0123456789AB a-very-long-component-name-with-many-words-in-it`,
      ["service-token-1234567890"],
    );
    expect(out).toContain(sha);
    expect(out).not.toContain("service-token-1234567890");
    expect(out).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz0123456789AB");
    expect(out).toContain("a-very-long-component-name-with-many-words-in-it");
  });
});

describe("PlayScheduler on the Fleet", () => {
  /** A coder that "ran" on a Fleet machine: edits come back uncommitted, the report in its answer. */
  function remoteCoders(machine = "groot2", opts: { evidence?: boolean } = {}) {
    const opened: OpenCoderInput[] = [];
    const finishers: Array<() => void> = [];
    const openCoder = async (input: OpenCoderInput): Promise<PlayCoderHandle> => {
      opened.push(input);
      input.onPlaced(machine);
      const wt = input.worktree.path;
      const done = new Promise<Awaited<PlayCoderHandle["done"]>>((resolve) => {
        finishers.push(() => {
          fs.writeFileSync(path.join(wt, `${input.job.key}.txt`), "from the node\n");
          fs.mkdirSync(path.join(wt, ".play-evidence"), { recursive: true });
          fs.writeFileSync(path.join(wt, ".play-evidence", "after.png"), PNG);
          const report = {
            summary: `Did ${input.job.key} on ${machine}`,
            criteria: input.job.criteria.map((id) => ({ id, status: "pass", note: "tested" })),
            checks: [{ name: "unit tests", command: "pnpm test", exitCode: 0 }],
            decisionsNeeded: ["push the branch"],
            artifacts: [
              {
                kind: "image",
                path: ".play-evidence/after.png",
                caption: "After",
                criterionId: input.job.criteria[0],
              },
            ],
          };
          const answer =
            opts.evidence === false
              ? "Done."
              : `Done.\n\n\`\`\`play-evidence\n${JSON.stringify(report)}\n\`\`\``;
          resolve({ ok: true, answer, machine });
        });
      });
      let stop!: (r: Awaited<PlayCoderHandle["done"]>) => void;
      const stopped = new Promise<Awaited<PlayCoderHandle["done"]>>((r) => (stop = r));
      return {
        sessionId: `s-${opened.length}`,
        sessionPath: null,
        done: Promise.race([done, stopped]),
        abort: (reason) => stop({ ok: false, error: reason, machine }),
      };
    };
    return { opened, finishers, openCoder };
  }

  it("commits a remote coder's edits with the trailers, records its evidence block and where it ran", async () => {
    const ledger = openLedger();
    const id = authorize(ledger, { summary: "one", jobs: [job("a1", repoA, [], ["ac1"])] });
    const { opened, finishers, openCoder } = remoteCoders();
    const { scheduler, notes } = makeScheduler(ledger, openCoder);
    scheduler.start();
    await until(() => opened.length === 1);
    const remotePrompt = opened[0]!.remotePrompt("groot2");
    expect(remotePrompt).toContain("Fleet machine groot2");
    expect(remotePrompt).toContain("```play-evidence");
    expect(remotePrompt).toContain("Don't commit");
    expect(remotePrompt).not.toContain(opened[0]!.worktree.path);
    expect(opened[0]!.prompt).toContain(opened[0]!.worktree.path);
    await until(() => ledger.jobsOf(id)[0]?.machine === "groot2");
    finishers[0]!();
    await until(() => ledger.jobsOf(id)[0]?.state === "failed");
    await scheduler.idle();
    const j = ledger.jobsOf(id)[0]!;
    expect(j.machine).toBe("groot2");
    expect(j.evidence?.reported).toBe(true);
    expect(j.evidence?.summary).toContain("Did a1 on groot2");
    expect(j.evidence?.criteria).toEqual([{ id: "ac1", status: "claimed_pass", note: "tested" }]);
    expect(j.evidence?.decisionsNeeded).toEqual(["push the branch"]);
    expect(j.evidence?.commits).toHaveLength(1);
    expect(j.evidence?.commits[0]?.trailers).toBe(true);
    expect(j.evidence?.changedFiles).toEqual(["a1.txt"]);
    expect(j.evidence?.artifacts).toHaveLength(1);
    const wt = j.worktree!;
    expect(fs.existsSync(path.join(wt, ".play-evidence"))).toBe(false);
    expect(git(wt, "status", "--porcelain")).toBe("");
    expect(notes.join("\n")).toContain("It ran on the Fleet machine groot2.");
    await scheduler.stop();
  });

  it("accepts a Fleet result only after a restricted local check of the returned commit", async () => {
    const ledger = openLedger();
    const id = authorize(ledger, { summary: "one", jobs: [job("a1", repoA, [], ["ac1"])] });
    const { opened, finishers, openCoder } = remoteCoders();
    const ran: string[] = [];
    const { scheduler } = makeScheduler(ledger, async (input) => {
      const remote = await openCoder(input);
      return {
        ...remote,
        review: async () => {
          const gate = createPlayCoderGate({
            job: { ...input.playJob, channelId: "ch", sessionId: () => "s" },
            cwd: () => input.worktree.path,
            project: repoA,
            askTimeoutMs: 1000,
            askUser: async () => false,
          });
          const tool = gate.wrapTool({
            ...input.tools[0]!,
            name: "bash",
            execute: (args) => {
              ran.push((args as { command: string }).command);
              return "Exit code: 0\n";
            },
          });
          for (const command of ["echo not-a-check", "git push", "pnpm test"])
            await tool.execute(
              { command },
              { signal: new AbortController().signal, toolCallId: "review" },
            );
        },
      };
    });
    scheduler.start();
    await until(() => opened.length === 1);
    finishers[0]!();
    await scheduler.idle();
    expect(ran).toEqual(["pnpm test"]);
    expect(ledger.jobsOf(id)[0]).toMatchObject({ state: "completed" });
    await scheduler.stop();
  });

  it("still commits a remote coder's edits when it sent no evidence block", async () => {
    const ledger = openLedger();
    const id = authorize(ledger, { summary: "one", jobs: [job("a1", repoA, [], ["ac1"])] });
    const { opened, finishers, openCoder } = remoteCoders("groot2", { evidence: false });
    const { scheduler } = makeScheduler(ledger, openCoder);
    scheduler.start();
    await until(() => opened.length === 1);
    finishers[0]!();
    await until(() => ledger.jobsOf(id)[0]?.state === "failed");
    await scheduler.idle();
    const j = ledger.jobsOf(id)[0]!;
    expect(j.evidence?.reported).toBe(false);
    expect(j.evidence?.commits).toHaveLength(1);
    await scheduler.stop();
  });

  it("leaves a remote coder's edits uncommitted, and says so, when the repo's commit hook refuses", async () => {
    const hooks = path.join(repoA, ".git", "hooks");
    fs.writeFileSync(path.join(hooks, "pre-commit"), "#!/bin/sh\necho no >&2\nexit 1\n", {
      mode: 0o755,
    });
    const ledger = openLedger();
    const id = authorize(ledger, { summary: "one", jobs: [job("a1", repoA, [], ["ac1"])] });
    const { opened, finishers, openCoder } = remoteCoders();
    const { scheduler, notes } = makeScheduler(ledger, openCoder);
    scheduler.start();
    await until(() => opened.length === 1);
    finishers[0]!();
    await until(() => ledger.jobsOf(id)[0]?.state === "failed");
    await scheduler.idle();
    const j = ledger.jobsOf(id)[0]!;
    expect(j.evidence?.commits).toHaveLength(0);
    expect(fs.readFileSync(path.join(j.worktree!, "a1.txt"), "utf8")).toBe("from the node\n");
    expect(notes.join("\n")).toContain("couldn't be committed");
    await scheduler.stop();
  });

  it("runs more jobs at once while Fleet machines have free slots", async () => {
    const jobs = [job("a1", repoA, [], [], true), job("a2", repoA, [], [], true)];
    jobs.push(job("a3", repoA, [], [], true));
    // This computer alone: one at a time.
    {
      const ledger = openLedger({ globalConcurrency: 1, perObjectiveConcurrency: 1 });
      authorize(ledger, { summary: "three", jobs });
      const { opened, openCoder } = remoteCoders();
      const { scheduler } = makeScheduler(ledger, openCoder);
      scheduler.start();
      await settle(scheduler);
      expect(opened).toHaveLength(1);
      await scheduler.stop(true);
    }
    // Two free Fleet slots: all three.
    fs.rmSync(playDir, { recursive: true, force: true });
    fs.mkdirSync(playDir, { recursive: true });
    key = pairOperator(playDir, false)!;
    const ledger = openLedger({ globalConcurrency: 1, perObjectiveConcurrency: 1 });
    authorize(ledger, { summary: "three", jobs });
    const { opened, openCoder } = remoteCoders();
    const scheduler = new PlayScheduler({
      ledger,
      worktreesRoot: path.join(tmp, "worktrees2"),
      broker: createMemoryApprovalBroker(),
      openCoder,
      tickMs: 60_000,
      fleetSlots: async () => 2,
    });
    scheduler.start();
    await until(() => opened.length === 3);
    expect(ledger.limits.globalConcurrency).toBeGreaterThanOrEqual(3);
    await scheduler.stop(true);
  });
});

describe("PlayScheduler Fleet capacity", () => {
  it("stops claiming for Fleet slots while a job claimed for one runs here instead", async () => {
    const jobs = ["a1", "a2", "a3", "a4"].map((k) => job(k, repoA, [], [], true));
    const ledger = openLedger({ globalConcurrency: 1, perObjectiveConcurrency: 1 });
    authorize(ledger, { summary: "four", jobs });
    const opened: OpenCoderInput[] = [];
    const openCoder = async (input: OpenCoderInput): Promise<PlayCoderHandle> => {
      opened.push(input);
      input.onPlaced(null); // every job ends up on this computer
      let end!: (r: { ok: boolean; error?: string }) => void;
      return {
        sessionId: `s-${opened.length}`,
        sessionPath: null,
        done: new Promise((r) => (end = r)),
        abort: (reason) => end({ ok: false, error: reason }),
      };
    };
    const scheduler = new PlayScheduler({
      ledger,
      worktreesRoot,
      broker: createMemoryApprovalBroker(),
      openCoder,
      tickMs: 60_000,
      // The probe keeps claiming 16 free slots the jobs never use.
      fleetSlots: async () => 16,
      fleetRefreshMs: 0,
    });
    scheduler.start();
    await settle(scheduler);
    // One local job plus at most one claimed for a Fleet slot, never 1 + 16.
    expect(opened.length).toBeLessThanOrEqual(2);
    await scheduler.stop(true);
  });
});

describe("Play's commit of remote work without a git identity", () => {
  it("commits as EZ Coder Play when this computer has none", async () => {
    const empty = path.join(tmp, "empty-home");
    fs.mkdirSync(empty, { recursive: true });
    const saved = { ...process.env };
    // No global/system git config and no identity from the environment.
    Object.assign(process.env, {
      HOME: empty,
      XDG_CONFIG_HOME: empty,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: path.join(empty, "none"),
    });
    for (const k of [
      "GIT_AUTHOR_NAME",
      "GIT_AUTHOR_EMAIL",
      "GIT_COMMITTER_NAME",
      "GIT_COMMITTER_EMAIL",
      "EMAIL",
    ])
      delete process.env[k];
    try {
      const ledger = openLedger();
      const id = authorize(ledger, { summary: "one", jobs: [job("a1", repoA, [], ["ac1"])] });
      git(repoA, "config", "user.useConfigOnly", "true");
      const opened: OpenCoderInput[] = [];
      const openCoder = async (input: OpenCoderInput): Promise<PlayCoderHandle> => {
        opened.push(input);
        input.onPlaced("groot2");
        fs.writeFileSync(path.join(input.worktree.path, "a1.txt"), "from the node\n");
        return {
          sessionId: "s",
          sessionPath: null,
          done: Promise.resolve({ ok: true, answer: "Done.", machine: "groot2" }),
          abort: () => {},
        };
      };
      const { scheduler } = makeScheduler(ledger, openCoder);
      scheduler.start();
      await until(() => ledger.jobsOf(id)[0]?.state === "failed");
      await scheduler.idle();
      const j = ledger.jobsOf(id)[0]!;
      expect(j.evidence?.commits).toHaveLength(1);
      expect(
        execFileSync("git", ["log", "-1", "--format=%an"], {
          cwd: j.worktree!,
          encoding: "utf8",
        }).trim(),
      ).toBe("EZ Coder Play");
      await scheduler.stop();
    } finally {
      process.env = saved;
    }
  });
});

describe("away: job checkpoints and version proof", () => {
  it("recovers an interrupted approval without repeating completed work or parking a ready project", async () => {
    const limits = { globalConcurrency: 1, perObjectiveConcurrency: 1 };
    const before = openLedger(limits);
    const id = authorize(before, {
      summary: "parallel",
      jobs: [
        job("baseline", repoB),
        job("delivery", repoA),
        job("ready", repoB, ["baseline"]),
        job("dependent", repoB, ["delivery"]),
      ],
    });
    const first = fakeCoders();
    const s1 = makeScheduler(before, first.openCoder).scheduler;
    s1.start();
    await until(() => first.coders.length === 1);
    await first.coders[0]!.finish({ commit: "baseline" });
    await until(() => !!before.jobsOf(id)[1]?.sessionId);
    const [done, delivery] = before.jobsOf(id);
    const pending = before.requestApproval({
      jobId: delivery!.jobId,
      kind: "risky",
      riskClass: "external",
      project: repoA,
      sessionId: delivery!.sessionId!,
      channelId: "ch",
      askId: "ask",
      action: { summary: "Send", detail: "send" },
      why: "",
      consequence: "",
      blocksDelivery: true,
    });
    // A parked coder keeps the repo, not the sole execution slot.
    expect(before.jobsOf(id)[2]?.state).toBe("running");
    await until(() => first.coders.length === 3);
    await first.coders[2]!.finish({ commit: "ready" });
    await until(() => before.jobsOf(id)[2]?.state === "completed");
    const queued = before.addFollowUpJob(id, job("more", repoB, ["ready"]));
    await until(() => before.job(queued.jobId)?.sessionId != null);
    // Leave an eligible sibling unclaimed at the crash boundary.
    const waiting = before.addFollowUpJob(id, job("other", repoB));
    const premature = grant("control", { objectiveId: id, action: "resume" });
    now = new Date(now.getTime() + 1000);
    before.compact();
    void s1.stop();
    const after = openLedger(limits);
    expect(after.recover().jobs.sort()).toEqual([delivery!.jobId, queued.jobId].sort());
    expect(after.recover().jobs).toEqual([]);
    expect(after.approval(pending.approval.approvalId)?.state).toBe("cancelled");
    expect(after.control(id, premature, key)).toMatchObject({ ok: false, error: "stale" });
    const second = fakeCoders();
    const s2 = makeScheduler(after, second.openCoder).scheduler;
    s2.start();
    await until(() => second.coders.length === 1);
    expect(second.coders[0]!.input.job.jobId).toBe(waiting.jobId);
    expect(after.job(delivery!.jobId)?.state).toBe("interrupted");
    const retry = grant("control", {
      objectiveId: id,
      action: "retry_job",
      jobId: delivery!.jobId,
    });
    expect(after.control(id, retry, key).ok).toBe(true);
    expect(after.control(id, retry, key)).toMatchObject({ error: "replayed" });
    await second.coders[0]!.finish({ commit: "other" });
    await until(() => second.coders.length === 2);
    expect(second.coders[1]!.input.worktree).toMatchObject({
      reused: true,
      path: delivery!.worktree,
    });
    expect(second.coders[1]!.input.prompt).toContain("Preserve completed steps");
    await second.coders[1]!.finish({ commit: "delivery" });
    await until(() => second.coders.length === 3);
    expect(second.coders[2]!.input.job.key).toBe("dependent");
    await second.coders[2]!.finish({ commit: "dependent" });
    await s2.idle();
    expect(after.job(queued.jobId)?.state).toBe("interrupted");
    expect(after.job(done!.jobId)).toEqual(done);
    expect(after.control(id, grant("control", { objectiveId: id, action: "resume" }), key).ok).toBe(
      true,
    );
    await until(() => second.coders.length === 4);
    await second.coders[3]!.finish({ commit: "more" });
    await s2.idle();
    expect(after.objective(id)?.state).toBe("completed");
    await s2.stop();
    const final = openLedger();
    expect(final.recover().jobs).toEqual([]);
    expect(final.claimNext()).toBeNull();
  });

  it.each(["claim only", "failed", "timeout", "dirty", "changed HEAD", "missing report"])(
    "doesn't unlock dependents on %s; independent work finishes",
    async (mode) => {
      const ledger = openLedger({ globalConcurrency: 1 });
      const id = authorize(ledger, {
        summary: "test",
        jobs: [
          job("export", repoA, [], ["ac1"]),
          job("send", repoA, ["export"]),
          job("other", repoB, [], ["ac2"]),
        ],
      });
      const { coders, openCoder } = fakeCoders();
      const s = makeScheduler(ledger, openCoder).scheduler;
      s.start();
      await until(() => coders.length === 1);
      const wt = coders[0]!.input.worktree.path;
      await coders[0]!.finish({
        commit: "totals",
        report: mode !== "missing report",
        observed:
          mode === "claim only"
            ? null
            : mode === "failed"
              ? "Exit code: 1\nExit code: 0\n"
              : mode === "timeout"
                ? "Exit code: TIMEOUT\n"
                : undefined,
        afterCheck() {
          if (mode === "dirty" || mode === "changed HEAD")
            fs.writeFileSync(path.join(wt, "totals.txt"), "changed\n");
          if (mode === "changed HEAD") git(wt, "commit", "-qam", "changed totals");
        },
      });
      await until(() => coders.length === 2);
      expect(coders[1]!.input.job.key).toBe("other");
      await coders[1]!.finish({ commit: "independent" });
      await s.idle();
      expect(ledger.jobsOf(id).map((j) => j.state)).toEqual(["failed", "queued", "completed"]);
      expect(ledger.objective(id)?.state).toBe("failed");
      expect(
        ledger.verify(
          id,
          grant("verify", { objectiveId: id, evidenceHash: ledger.evidenceHashOf(id) }),
          key,
        ).ok,
      ).toBe(false);
      await s.stop();
    },
  );
});

it("observes a real gated bash check at a clean commit; a later commit invalidates it", async () => {
  const { createBashTool } = await import("@prestyj/engine/internal/tools/bash.js");
  const { ProcessManager } = await import("@prestyj/engine/internal/core/process-manager.js");
  const { useFakeHome } = await import("@prestyj/engine/internal/test-support/fake-home.js");
  const restore = useFakeHome(tmp);
  const manager = new ProcessManager();
  const ledger = openLedger();
  const id = authorize(ledger, { summary: "run", jobs: [job("a", repoA)] });
  const { coders, openCoder } = fakeCoders();
  const scheduler = makeScheduler(ledger, openCoder).scheduler;
  try {
    scheduler.start();
    await until(() => coders.length === 1);
    const { input } = coders[0]!;
    const wt = input.worktree.path;
    fs.writeFileSync(path.join(wt, "total.test.cjs"), "require('node:assert').equal(2+2,4)\n");
    git(wt, "add", "total.test.cjs");
    git(wt, "commit", "-qm", "reconcile totals");
    const gate = createPlayCoderGate({
      job: { ...input.playJob, channelId: "ch", sessionId: () => "session-1" },
      cwd: () => wt,
      project: repoA,
      askTimeoutMs: 1000,
      askUser: async () => false,
    });
    const command = "node --test total.test.cjs";
    const context = { signal: new AbortController().signal, toolCallId: "test" };
    const ran = await gate.wrapTool(createBashTool(wt, manager)).execute({ command }, context);
    expect(ran).toMatch(/^Exit code: 0/);
    await input.tools[0]!.execute(
      {
        summary: "OK",
        checks: [{ name: "totals", command, exitCode: 0 }],
        criteria: [],
        artifacts: [],
        blockers: [],
        risks: [],
        decisionsNeeded: [],
      },
      context,
    );
    await coders[0]!.finish({ report: false, observed: null });
    await scheduler.idle();
    const j = ledger.jobsOf(id)[0]!;
    expect(j.evidence?.checks[0]).toMatchObject({ observed: true, exitCode: 0, command });
    expect(j.state).toBe("completed");
    git(wt, "commit", "--allow-empty", "-qm", "later version");
    const { reviewedView } = await import("./proof.js");
    expect(await reviewedView(ledger, id, () => true)).toMatchObject({
      state: "failed",
      evidence: { current: false },
    });
  } finally {
    await scheduler.stop(true);
    manager.shutdownAll();
    restore();
  }
});

describe("objective work and a project's Play auto-approve switch", () => {
  it("a risky step still waits on the phone's ledger approval, also from a fresh task-run session", async () => {
    // The user's plain channel has repoA's auto-approve switch on.
    const agentDir = path.join(tmp, "agent");
    const root = playRoot(agentDir);
    const made = await createChannel(root, { name: "Crew" });
    if (!made.ok) throw new Error(made.error);
    await addChannelFolder(root, made.value.id, repoA);
    const on = await updateChannel(root, made.value.id, {
      autoApprove: { folder: repoA, on: true },
    });
    expect(on.ok).toBe(true);

    const ledger = openLedger();
    const broker = createLedgerApprovalBroker(ledger);
    const id = authorize(ledger, { summary: "one", jobs: [job("ship", repoA)] });
    const ran: string[] = [];
    const askUser = vi.fn(async () => true);
    const outcomes: string[] = [];
    let settle!: (r: { ok: boolean; error?: string }) => void;
    let currentSession = "session-1";
    const openCoder = async (input: OpenCoderInput): Promise<PlayCoderHandle> => {
      // As the sidecar builds a coder's gate, with the switched-on channel (worst case).
      const gate = createPlayCoderGate({
        project: input.job.project,
        cwd: () => input.worktree.path,
        agentDir,
        channelId: made.value.id,
        askTimeoutMs: 1000,
        askUser,
        job: { ...input.playJob, channelId: made.value.id, sessionId: () => currentSession },
      });
      const bash = gate.wrapTool({
        ...input.tools[0]!,
        name: "bash",
        execute: (args) => {
          ran.push((args as { command: string }).command);
          return "Exit code: 0\n";
        },
      });
      const step = (command: string) =>
        Promise.resolve(
          bash.execute({ command }, { signal: new AbortController().signal, toolCallId: "d" }),
        ).then(
          (r) => outcomes.push(String(r)),
          (e: unknown) => outcomes.push(`threw: ${String(e)}`),
        );
      // After the scheduler has attached this session to the job.
      setTimeout(() => {
        void step("vercel deploy --prod");
        // A task run in this window starts a fresh session: it has no claim on the job's approvals.
        setTimeout(() => {
          currentSession = "session-task-run";
          void step("vercel deploy --prod --force");
        }, 50);
      }, 50);
      const done = new Promise<{ ok: boolean; error?: string }>((r) => (settle = r));
      return {
        sessionId: "session-1",
        sessionPath: null,
        done,
        abort: (reason) => settle({ ok: false, error: reason }),
      };
    };
    const scheduler = new PlayScheduler({
      ledger,
      worktreesRoot,
      broker,
      openCoder,
      notifyCaptain: () => {},
      tickMs: 60_000,
    });
    scheduler.start();
    await until(() => ledger.approvals({ objectiveId: id, state: "pending" }).length === 1);
    await until(() => outcomes.length === 1);
    await new Promise((r) => setTimeout(r, 300));
    const pending = ledger.approvals({ objectiveId: id, state: "pending" });
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ riskClass: "deploy", sessionId: "session-1" });
    expect(pending[0]?.action.detail).not.toContain("--force");
    // The fresh session's request is refused outright (the ledger binds approvals to the job's session).
    expect(outcomes[0]).toMatch(/^Error: Blocked by Play: vercel deploy/);
    expect(ran).toEqual([]);
    expect(askUser).not.toHaveBeenCalled();

    // Nobody approves: cancelling the objective closes the ask, and the step never runs.
    const cancelled = ledger.control(
      id,
      grant("control", { objectiveId: id, action: "cancel" }),
      key,
    );
    expect(cancelled.ok).toBe(true);
    await until(() => outcomes.length === 2);
    expect(outcomes[1]).toMatch(
      /^Error: Blocked by Play: the job was stopped before vercel deploy/,
    );
    settle({ ok: false, error: "cancelled" });
    await scheduler.stop();
    expect(ran).toEqual([]);
    expect(ledger.approvals({ objectiveId: id, state: "approved" })).toEqual([]);
    broker.close();
  });
});
