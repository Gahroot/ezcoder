import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentTool } from "@prestyj/agent";
import type { PlayGrantKind, PlayProposal } from "@prestyj/protocol";
import { PlayLedger } from "@prestyj/engine/internal/core/play-ledger.js";
import { mintGrant, pairOperator } from "@prestyj/engine/internal/core/play-ledger-grants.js";
import { createMemoryApprovalBroker } from "@prestyj/engine/internal/core/play-approvals.js";
import { readChannels, setChannelAbout } from "@prestyj/engine/internal/core/play-channels.js";
import { createObjectiveLeadTools, startObjectiveJob } from "./objective-captain.js";
import { createPlayObjectiveWiring } from "./wiring.js";
import { createPlayDesktopApprovals } from "./desktop.js";

let tmp: string;
let playDir: string;
let key: string;
// Channels store folders resolved (a drive letter is prepended on Windows).
const A = path.resolve("/repos/app");
const B = path.resolve("/repos/api");
const C = path.resolve("/repos/web");
const ctx = { signal: new AbortController().signal, toolCallId: "t" };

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
      { path: A, name: "app", daveProjectId: "u1", role: "primary" },
      { path: B, name: "api", daveProjectId: "u2", role: "related" },
    ],
    definitionOfDone: ["export works end to end"],
    acceptanceCriteria: [
      { id: "ac1", text: "CSV export button" },
      { id: "ac2", text: "API endpoint" },
    ],
    context: "Build an export.",
    dependencies: [],
    uncertainties: ["CSV or XLSX?"],
    humanOnly: ["Email the client"],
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

function grant(kind: PlayGrantKind, subject: Record<string, unknown>) {
  return mintGrant(key, { kind, subject, operator: { id: "dev1", via: "phone" } });
}

function submit(ledger: PlayLedger): string {
  const p = proposal();
  const res = ledger.submit(
    p,
    grant("plan", { idempotencyKey: p.idempotencyKey, proposalRevision: p.revision }),
    key,
  );
  if (!res.ok) throw new Error(res.error);
  return res.value.objective.objectiveId;
}

function tools(ledger: PlayLedger, objectiveId: string) {
  const list = createObjectiveLeadTools({
    ledger: () => ledger,
    objectiveId,
    channelId: "o-test",
    sessionId: () => "captain-session",
  });
  const by = (name: string) => list.find((t) => t.name === name) as AgentTool;
  return {
    propose: by("propose_plan"),
    scope: by("request_scope"),
    status: by("objective_status"),
  };
}

const PLAN = {
  summary: "API first, then the app",
  jobs: [
    { key: "api", project: "api", title: "Endpoint", text: "Add /export", criteria: ["ac2"] },
    {
      key: "app",
      project: A,
      title: "Button",
      text: "Call /export",
      dependsOn: ["api"],
      criteria: ["ac1"],
    },
  ],
};

function authorize(ledger: PlayLedger, objectiveId: string): void {
  const o = ledger.objective(objectiveId)!;
  const res = ledger.authorize(
    objectiveId,
    grant("execute", {
      objectiveId,
      planHash: o.planHash,
      proposalRevision: o.source.revision,
      projects: [A, B],
    }),
    key,
  );
  if (!res.ok) throw new Error(`${res.error}: ${res.detail}`);
}

beforeEach(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "play-obj-")));
  playDir = path.join(tmp, "play");
  fs.mkdirSync(playDir, { recursive: true });
  key = pairOperator(playDir, false)!;
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("objective captain tools", () => {
  it("propose_plan records the plan; nothing is queued before authorization", async () => {
    const ledger = PlayLedger.open({ playDir });
    const id = submit(ledger);
    const { propose } = tools(ledger, id);
    const out = String(await propose.execute(propose.parameters.parse(PLAN), ctx));
    expect(out).toMatch(/planHash [0-9a-f]{64}/);
    const o = ledger.objective(id)!;
    expect(o.state).toBe("awaiting_approval");
    const jobs = ledger.jobsOf(id);
    expect(jobs.map((j) => [j.key, j.project, j.state])).toEqual([
      ["api", B, "planned"],
      ["app", A, "planned"],
    ]);
    expect(ledger.claimNext()).toBeNull();
  });

  it("propose_plan refuses projects outside the scope", async () => {
    const ledger = PlayLedger.open({ playDir });
    const id = submit(ledger);
    const { propose } = tools(ledger, id);
    const bad = { ...PLAN, jobs: [{ ...PLAN.jobs[0]!, project: C }] };
    expect(String(await propose.execute(propose.parameters.parse(bad), ctx))).toMatch(
      /not recorded.*outside the objective's scope/,
    );
    expect(ledger.objective(id)!.state).toBe("planning");
  });

  it("request_scope raises a pending scope approval bound to the captain's session", async () => {
    const ledger = PlayLedger.open({ playDir });
    const id = submit(ledger);
    const { scope } = tools(ledger, id);
    const out = String(
      await scope.execute(
        scope.parameters.parse({ projects: [C, A], why: "The web app shows it" }),
        ctx,
      ),
    );
    expect(out).toMatch(/Scope request pa_/);
    const [a] = ledger.approvals({ state: "pending" });
    expect(a).toMatchObject({ kind: "scope", addProjects: [C], sessionId: "captain-session" });
  });

  it("start_job: refused before authorization and outside scope, a follow-up after", async () => {
    const ledger = PlayLedger.open({ playDir });
    const id = submit(ledger);
    expect(startObjectiveJob(ledger, id, { project: "api", text: "x" })).toMatch(
      /Not started.*planning/,
    );
    const { propose } = tools(ledger, id);
    await propose.execute(propose.parameters.parse(PLAN), ctx);
    authorize(ledger, id);
    expect(startObjectiveJob(ledger, id, { project: C, text: "x" })).toMatch(/request_scope/);
    expect(
      startObjectiveJob(ledger, id, { project: "api", title: "Docs", text: "Document it" }),
    ).toMatch(/Follow-up job f-docs queued in api/);
    expect(ledger.jobsOf(id).find((j) => j.key === "f-docs")).toMatchObject({
      followUp: true,
      state: "queued",
      project: B,
    });
  });
});

describe("objective wiring", () => {
  it("opens the objective's channel, waits for descriptions, then sends the captain its planning turn", async () => {
    const ledger = PlayLedger.open({ playDir });
    const notifyLead = vi.fn(async (_c: string, _f: string, _t: string) => {});
    const readProjects = vi.fn((channelId: string, folders: readonly string[]) => {
      for (const f of folders)
        void setChannelAbout(playDir, channelId, f, `About ${path.basename(f)}`);
    });
    const wiring = createPlayObjectiveWiring({
      ledger,
      broker: createMemoryApprovalBroker(),
      playDir,
      worktreesRoot: path.join(tmp, "worktrees"),
      readProjects,
      notifyLead,
      openCoder: () => Promise.reject(new Error("no coders in this test")),
      isLeaseHolder: () => true,
      pollMs: 10,
      tickMs: 60_000,
    });
    wiring.start();
    const id = submit(ledger);
    await wiring.idle();
    const [channel] = await readChannels(playDir);
    expect(channel).toMatchObject({ objectiveId: id, folders: [A, B] });
    expect(ledger.objective(id)!.channelId).toBe(channel!.id);
    expect(readProjects).toHaveBeenCalledWith(channel!.id, [A, B]);
    expect(notifyLead).toHaveBeenCalledTimes(1);
    const [to, from, text] = notifyLead.mock.calls[0]!;
    expect([to, from]).toEqual([channel!.id, "Play"]);
    expect(text).toContain("Clients can export reports");
    expect(text).toContain("ac1: CSV export button");
    expect(text).toContain("Email the client");
    expect(text).toContain("propose_plan");

    // Authorization reaches the captain; cancelling archives the channel.
    const { propose } = tools(ledger, id);
    await propose.execute(propose.parameters.parse(PLAN), ctx);
    authorize(ledger, id);
    await wiring.idle();
    expect(notifyLead.mock.calls.at(-1)?.[2]).toMatch(/authorized the plan/);
    const cancel = ledger.control(id, grant("control", { objectiveId: id, action: "cancel" }), key);
    expect(cancel.ok).toBe(true);
    await wiring.idle();
    expect((await readChannels(playDir))[0]?.archived).toBe(true);
    await wiring.stop();
  });

  it("plans anyway with placeholder descriptions when readers don't finish", async () => {
    const ledger = PlayLedger.open({ playDir });
    const notifyLead = vi.fn(async () => {});
    const wiring = createPlayObjectiveWiring({
      ledger,
      broker: createMemoryApprovalBroker(),
      playDir,
      worktreesRoot: path.join(tmp, "worktrees"),
      readProjects: () => {},
      notifyLead,
      openCoder: () => Promise.reject(new Error("unused")),
      isLeaseHolder: () => true,
      describeWaitMs: 30,
      pollMs: 10,
      tickMs: 60_000,
    });
    wiring.start();
    submit(ledger);
    await wiring.idle();
    const [channel] = await readChannels(playDir);
    expect(channel?.about[A]).toMatch(/^app: a primary project/);
    expect(notifyLead).toHaveBeenCalledTimes(1);
    await wiring.stop();
  });

  it("does nothing outside the lease holder", async () => {
    const ledger = PlayLedger.open({ playDir });
    const notifyLead = vi.fn(async () => {});
    const wiring = createPlayObjectiveWiring({
      ledger,
      broker: createMemoryApprovalBroker(),
      playDir,
      worktreesRoot: path.join(tmp, "worktrees"),
      readProjects: () => {},
      notifyLead,
      openCoder: () => Promise.reject(new Error("unused")),
      isLeaseHolder: () => false,
      tickMs: 60_000,
    });
    wiring.start();
    submit(ledger);
    await wiring.idle();
    expect(await readChannels(playDir)).toHaveLength(0);
    await wiring.stop();
  });
});

describe("desktop approvals", () => {
  it("answers a pending approval with a via:desktop grant; the second answer is not_pending", async () => {
    const ledger = PlayLedger.open({ playDir });
    const id = submit(ledger);
    const { scope } = tools(ledger, id);
    await scope.execute(scope.parameters.parse({ projects: [C], why: "needed" }), ctx);
    const desktop = createPlayDesktopApprovals({ playDir, ledger: () => ledger });
    const state = desktop.state()!;
    expect(state.approvals).toHaveLength(1);
    expect(state.objectives[0]?.objectiveId).toBe(id);
    expect(state.objectives[0]?.proposal.context).toBe("");
    expect(state.history.map((e) => e.type)).toContain("approval.requested");
    const approvalId = state.approvals[0]!.approvalId;
    const first = desktop.answer(approvalId, "deny");
    expect(first).toMatchObject({
      ok: true,
      approval: { state: "denied", answeredVia: "desktop" },
    });
    expect(desktop.answer(approvalId, "approve")).toMatchObject({
      ok: false,
      error: "not_pending",
    });
  });

  it("approves a scope request with a scope grant (projects added)", async () => {
    const ledger = PlayLedger.open({ playDir });
    const id = submit(ledger);
    const { propose, scope } = tools(ledger, id);
    await propose.execute(propose.parameters.parse(PLAN), ctx);
    authorize(ledger, id);
    await scope.execute(scope.parameters.parse({ projects: [C], why: "needed" }), ctx);
    const desktop = createPlayDesktopApprovals({ playDir, ledger: () => ledger });
    const approvalId = desktop.state()!.approvals[0]!.approvalId;
    expect(desktop.answer(approvalId, "approve")).toMatchObject({ ok: true });
    expect(ledger.objective(id)!.authorizedProjects).toContain(C);
  });

  it("refuses when no operator is paired", () => {
    fs.rmSync(path.join(playDir, "operators.json"));
    const ledger = PlayLedger.open({ playDir });
    const desktop = createPlayDesktopApprovals({ playDir, ledger: () => ledger });
    expect(desktop.answer("pa_x", "deny")).toMatchObject({ ok: false, status: 404 });
  });
});
