import fs from "node:fs";
import { execFileSync } from "node:child_process";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
  PlayChannel,
  PlayGrantKind,
  PlayObjectiveView,
  PlayProposal,
} from "@prestyj/protocol";
import { PlayLedger } from "@prestyj/engine/internal/core/play-ledger.js";
import {
  createLedgerApprovalBroker,
  type PlayLedgerBroker,
} from "@prestyj/engine/internal/core/play-ledger-broker.js";
import {
  canonicalHash,
  mintGrant,
  sha256Hex,
} from "@prestyj/engine/internal/core/play-ledger-grants.js";
import type { AskUserPrompt } from "@prestyj/engine/internal/core/ask-user.js";
import { createPlayRequests, type PlayRequests, type PlayRequestSession } from "./requests.js";
import { handlePlayServiceRoutes, sniffContentType, type PlayServiceRoutesDeps } from "./routes.js";

const TOKEN = "t".repeat(32);
let tmp: string;
let playDir: string;
let repo: string;
let ledger: PlayLedger | null;
let broker: PlayLedgerBroker | null;
let server: http.Server;
let base: string;
let key: string;
let messages: [string, string][];
let created: string[];
let shutdowns: number;
let asks: Map<string, AskUserPrompt[]>;
let answered: [string, string, Record<string, unknown>][];
let requests: PlayRequests;
const channels: PlayChannel[] = [
  {
    id: "ch1",
    name: "Export",
    lead: "Capitano",
    folders: [],
    about: {},
    jobs: [],
    watch: {},
    projectWatch: {},
    objectiveId: "po_x",
    createdAt: "2026-12-07T09:00:00.000Z",
  } as unknown as PlayChannel,
];

function proposal(over: Partial<PlayProposal> = {}): PlayProposal {
  return {
    schema: "dave.objective-proposal/v1",
    proposalId: "0123456789abcdef",
    revision: "fedcba9876543210",
    idempotencyKey: "dave:0123456789abcdef:fedcba9876543210",
    title: "Ship the export",
    outcome: "Clients export reports",
    basis: "confirmed",
    executable: true,
    targets: [{ path: repo, name: "app", daveProjectId: "u1", role: "primary" }],
    definitionOfDone: ["works"],
    acceptanceCriteria: [{ id: "ac1", text: "CSV" }],
    context: "ctx",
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
    ...over,
  };
}

async function call(
  method: string,
  url: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; json: Record<string, unknown>; text: string; type: string | null }> {
  const res = await fetch(`${base}${url}`, {
    method,
    headers: { "x-ez-token": TOKEN, "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    /* bytes */
  }
  return { status: res.status, json, text, type: res.headers.get("content-type") };
}

const grant = (kind: PlayGrantKind, subject: Record<string, unknown>) =>
  mintGrant(key, { kind, subject, operator: { id: "dev1", via: "phone" } });

async function pair(): Promise<void> {
  const res = await call("POST", "/play/v1/pair", {});
  expect(res.status).toBe(200);
  key = res.json.key as string;
}

async function submit(p = proposal()): Promise<PlayObjectiveView> {
  const res = await call("POST", "/play/v1/objectives", {
    proposal: p,
    grant: grant("plan", { idempotencyKey: p.idempotencyKey, proposalRevision: p.revision }),
  });
  expect(res.status).toBe(201);
  return res.json as unknown as PlayObjectiveView;
}

async function authorized(): Promise<PlayObjectiveView> {
  const o = await submit();
  const { planHash } = ledger!.setPlan(o.objectiveId, {
    summary: "one job",
    jobs: [
      {
        key: "a",
        project: repo,
        title: "A",
        text: "do",
        dependsOn: [],
        criteria: ["ac1"],
        parallelSafe: false,
      },
    ],
  });
  const res = await call("POST", `/play/v1/objectives/${o.objectiveId}/authorize`, {
    grant: grant("execute", {
      objectiveId: o.objectiveId,
      planHash,
      proposalRevision: o.source.revision,
      projects: [repo],
    }),
  });
  expect(res.status).toBe(200);
  return res.json as unknown as PlayObjectiveView;
}

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ez-play-api-"));
  playDir = path.join(tmp, "play");
  repo = path.join(tmp, "app");
  fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
  ledger = PlayLedger.open({ playDir });
  broker = createLedgerApprovalBroker(ledger);
  messages = [];
  created = [];
  shutdowns = 0;
  asks = new Map();
  answered = [];
  const session = (id: string, channelId: string, project: string | null): PlayRequestSession => ({
    id,
    playChannelId: channelId,
    playProject: project,
    openAsks: () => asks.get(id) ?? [],
    answerAsk: (askId, answers, via = "desktop") => {
      const open = asks.get(id) ?? [];
      if (!open.some((a) => a.id === askId)) return false;
      asks.set(
        id,
        open.filter((a) => a.id !== askId),
      );
      answered.push([id, askId, answers]);
      requests.answered(id, askId, via);
      return true;
    },
  });
  const sessions = [session("s-cap", "ch1", null), session("s-cod", "ch1", "/work/app")];
  requests = createPlayRequests({ ledger: () => ledger, sessions: () => sessions });
  const deps: PlayServiceRoutesDeps = {
    requests: () => requests.list(),
    answerRequest: (id, answers, via) => requests.answer(id, answers, via),
    playDir,
    version: "9.9.9",
    persistent: true,
    ledger: () => ledger,
    broker: () => broker,
    authorized: (req) => req.headers["x-ez-token"] === TOKEN,
    channels: async () => channels,
    messageCaptain: async (id, text) => {
      messages.push([id, text]);
    },
    onObjectiveCreated: (id) => created.push(id),
    heartbeatMs: 50,
    shutdown: () => {
      shutdowns++;
    },
  };
  server = http.createServer((req, res) => {
    if (!handlePlayServiceRoutes(deps, req, res, req.url ?? "/", req.method ?? "GET")) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  broker?.close();
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("/play/v1", () => {
  it("shuts down on request, refusing while jobs run unless forced", async () => {
    await pair();
    await authorized();
    ledger!.claimNext();
    expect(await call("POST", "/play/v1/shutdown", {})).toMatchObject({
      status: 409,
      json: { error: "jobs_running", runningJobs: 1 },
    });
    expect(await call("POST", "/play/v1/shutdown", {}, { "x-ez-token": "wrong" })).toMatchObject({
      status: 401,
    });
    expect(shutdowns).toBe(0);
    expect(await call("POST", "/play/v1/shutdown", { force: true })).toMatchObject({
      status: 202,
      json: { ok: true, pid: process.pid },
    });
    await new Promise((r) => setTimeout(r, 150));
    expect(shutdowns).toBe(1);
  });

  it("requires the service token", async () => {
    const res = await call("GET", "/play/v1/health", undefined, { "x-ez-token": "wrong" });
    expect(res.status).toBe(401);
  });

  it("reports health; non-holders answer 503 except health and pair", async () => {
    expect((await call("GET", "/play/v1/health")).json).toMatchObject({
      version: "9.9.9",
      schemaVersion: 1,
      leaseHolder: true,
      runningJobs: 0,
      features: expect.arrayContaining(["objectives", "requests", "artifacts.v2"]),
    });
    ledger = null;
    expect((await call("GET", "/play/v1/health")).json).toMatchObject({ leaseHolder: false });
    expect(await call("GET", "/play/v1/objectives")).toMatchObject({
      status: 503,
      json: { error: "not_lease_holder" },
    });
  });

  it("pairs once with a 64-hex key; rotate replaces it", async () => {
    await pair();
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(await call("POST", "/play/v1/pair", {})).toMatchObject({
      status: 409,
      json: { error: "already_paired" },
    });
    const rotated = await call("POST", "/play/v1/pair", { rotate: true });
    expect(rotated.status).toBe(200);
    expect(rotated.json.key).not.toBe(key);
  });

  it("submits idempotently, lists and gets objectives with planHash/evidenceHash", async () => {
    await pair();
    const p = proposal();
    const body = {
      proposal: p,
      grant: grant("plan", { idempotencyKey: p.idempotencyKey, proposalRevision: p.revision }),
    };
    const first = await call("POST", "/play/v1/objectives", body);
    expect(first.status).toBe(201);
    expect(first.json).toMatchObject({
      state: "planning",
      planHash: null,
      evidenceHash: null,
      jobs: [],
      approvals: [],
    });
    const again = await call("POST", "/play/v1/objectives", body);
    expect(again.status).toBe(200);
    expect(again.json.objectiveId).toBe(first.json.objectiveId);
    expect(created).toEqual([first.json.objectiveId]);
    const list = await call("GET", "/play/v1/objectives");
    expect((list.json.objectives as unknown[]).length).toBe(1);
    const one = await call("GET", `/play/v1/objectives/${first.json.objectiveId as string}`);
    expect(one.json.idempotencyKey).toBe(p.idempotencyKey);
    expect((await call("GET", "/play/v1/objectives/po_nope")).status).toBe(404);
  });

  it("validates proposals: executable, git targets, JSON, size", async () => {
    await pair();
    const p = proposal({ executable: false, nonExecutableReason: "tentative" });
    const g = grant("plan", { idempotencyKey: p.idempotencyKey, proposalRevision: p.revision });
    expect(await call("POST", "/play/v1/objectives", { proposal: p, grant: g })).toMatchObject({
      status: 400,
      json: { error: "invalid" },
    });
    const notRepo = proposal({
      targets: [{ path: tmp, name: "x", daveProjectId: "u", role: "primary" }],
    });
    const res = await call("POST", "/play/v1/objectives", { proposal: notRepo, grant: g });
    expect(res).toMatchObject({ status: 400 });
    expect(res.json.detail).toMatch(/not a git repository/);
    expect((await call("POST", "/play/v1/objectives", "{nope")).status).toBe(400);
    const big = await fetch(`${base}/play/v1/objectives`, {
      method: "POST",
      headers: { "x-ez-token": TOKEN },
      body: JSON.stringify({ pad: "x".repeat(300 * 1024) }),
    }).catch(() => null);
    expect(big === null || big.status === 413).toBe(true);
  });

  it("rejects grants over HTTP with 409 and every contract reason", async () => {
    await pair();
    const o = await submit();
    const { planHash } = ledger!.setPlan(o.objectiveId, {
      summary: "",
      jobs: [
        {
          key: "a",
          project: repo,
          title: "A",
          text: "x",
          dependsOn: [],
          criteria: [],
          parallelSafe: false,
        },
      ],
    });
    const url = `/play/v1/objectives/${o.objectiveId}/authorize`;
    const sub = {
      objectiveId: o.objectiveId,
      planHash,
      proposalRevision: o.source.revision,
      projects: [repo],
    };
    const reason = async (g: unknown) => {
      const res = await call("POST", url, { grant: g });
      expect(res.status).toBe(409);
      return res.json.error;
    };
    expect(await reason({ ...grant("execute", sub), mac: "0".repeat(64) })).toBe("bad_mac");
    const expired = mintGrant(key, {
      kind: "execute",
      subject: sub,
      now: new Date(Date.now() - 48 * 3600_000),
    });
    expect(await reason(expired)).toBe("expired");
    expect(await reason(grant("execute", { ...sub, planHash: "f".repeat(64) }))).toBe("stale");
    expect(await reason(grant("execute", { ...sub, projects: ["/elsewhere"] }))).toBe("mismatch");
    const good = grant("execute", sub);
    expect((await call("POST", url, { grant: good })).status).toBe(200);
    expect(await reason(good)).toBe("replayed");
    expect(await reason(grant("execute", sub))).toBe("not_pending");
    const events = ledger!
      .events()
      .events.filter((e) => e.type === "grant.rejected")
      .map((e) => e.data.reason);
    expect(events).toEqual(["bad_mac", "expired", "stale", "mismatch", "replayed", "not_pending"]);
  });

  it("answers approvals through the broker (decision grant bound to actionHash/sessionId)", async () => {
    await pair();
    const o = await authorized();
    const job = ledger!.claimNext()!;
    const outcome = broker!.requestRisky({
      objectiveId: o.objectiveId,
      jobId: job.jobId,
      channelId: "ch1",
      sessionId: "sess1",
      project: repo,
      riskClass: "push",
      summary: "git push",
      detail: "git push origin play/x/a",
      why: "share",
      consequence: "public",
      blocksDelivery: true,
    });
    const list = await call("GET", "/play/v1/approvals?state=pending");
    const [a] = list.json.approvals as { approvalId: string; actionHash: string }[];
    expect(a).toBeDefined();
    const url = `/play/v1/approvals/${a!.approvalId}/answer`;
    const subject = {
      approvalId: a!.approvalId,
      actionHash: a!.actionHash,
      sessionId: "sess1",
      decision: "approve",
    };
    expect(
      await call("POST", url, { grant: grant("decision", { ...subject, sessionId: "other" }) }),
    ).toMatchObject({
      status: 409,
      json: { error: "mismatch" },
    });
    const ok = await call("POST", url, { grant: grant("decision", subject), answer: "yes" });
    expect(ok).toMatchObject({
      status: 200,
      json: { decision: "approve", approval: { state: "approved", answer: "yes" } },
    });
    await expect(outcome).resolves.toBe("approved");
    expect(await call("POST", url, { grant: grant("decision", subject) })).toMatchObject({
      status: 409,
      json: { error: "not_pending" },
    });
    expect((await call("GET", "/play/v1/approvals?state=bogus")).status).toBe(400);
    expect((await call("POST", "/play/v1/approvals/pa_nope/answer", {})).status).toBe(404);
  });

  async function completed() {
    const git = (...args: string[]) =>
      execFileSync(
        "git",
        ["-c", "user.name=Play Test", "-c", "user.email=test@play.invalid", ...args],
        { cwd: repo, encoding: "utf8" },
      ).trim();
    git("init", "-q", "-b", "main");
    git("commit", "-qm", "start", "--allow-empty");
    await pair();
    const o = await authorized();
    const job = ledger!.claimNext()!;
    ledger!.attachJob(job.jobId, { worktree: repo, branch: "main" });
    ledger!.setEvidence(job.jobId, {
      baseCommit: null,
      headCommit: git("rev-parse", "HEAD"),
      commits: [],
      changedFiles: [],
      diffStat: "",
      checks: [{ name: "test", exitCode: 0, observed: true }],
      criteria: [{ id: "ac1", status: "claimed_pass", note: "" }],
      risks: [],
      blockers: [],
      decisionsNeeded: [],
      summary: "",
      artifacts: [],
      reported: true,
    });
    ledger!.finishJob(job.jobId, "completed");
    const view = (await call("GET", `/play/v1/objectives/${o.objectiveId}`)).json;
    expect(view.state).toBe("completed");
    expect(view.evidenceHash).toMatch(/^[0-9a-f]{64}$/);
    expect(view.evidence).toMatchObject({ current: true });
    return { o, view, git, vurl: `/play/v1/objectives/${o.objectiveId}/verify` };
  }

  it.each(["dirty", "new HEAD", "unavailable"])(
    "withdraws proof on %s before accepting a verify grant",
    async (mode) => {
      const { o, view, git, vurl } = await completed();
      const signed = grant("verify", {
        objectiveId: o.objectiveId,
        evidenceHash: view.evidenceHash,
      });
      fs.writeFileSync(path.join(repo, "total"), "changed");
      if (mode === "new HEAD") {
        git("add", "total");
        git("commit", "-qm", "changed total");
      }
      if (mode === "unavailable") fs.renameSync(repo, repo + "-moved");
      expect(await call("POST", vurl, { grant: signed })).toMatchObject({
        status: 409,
        json: { error: "stale" },
      });
      const refreshed = await call("GET", `/play/v1/objectives/${o.objectiveId}`);
      expect(refreshed.json).toMatchObject({
        state: "failed",
        evidence: { current: false },
        verifiedBy: null,
      });
      expect(refreshed.json.evidenceHash).not.toBe(view.evidenceHash);
      expect(await call("POST", vurl, { grant: signed })).toMatchObject({
        status: 409,
        json: { error: "replayed" },
      });
    },
  );

  it("controls and verifies objectives", async () => {
    const { o, view, vurl } = await completed();
    expect(
      await call("POST", vurl, {
        grant: grant("verify", { objectiveId: o.objectiveId, evidenceHash: "0".repeat(64) }),
      }),
    ).toMatchObject({
      status: 409,
      json: { error: "stale" },
    });
    const ok = await call("POST", vurl, {
      grant: grant("verify", { objectiveId: o.objectiveId, evidenceHash: view.evidenceHash }),
    });
    expect(ok).toMatchObject({
      status: 200,
      json: { state: "verified", verifiedBy: { via: "phone" } },
    });
    fs.writeFileSync(path.join(repo, "changed-after-review"), "new total");
    expect((await call("GET", `/play/v1/objectives/${o.objectiveId}`)).json).toMatchObject({
      state: "verified",
      verifiedBy: { via: "phone" },
      evidence: { current: false },
    });
    const curl = `/play/v1/objectives/${o.objectiveId}/control`;
    expect(
      await call("POST", curl, {
        grant: grant("control", { objectiveId: o.objectiveId, action: "cancel" }),
      }),
    ).toMatchObject({
      status: 409,
      json: { error: "not_pending" },
    });
  });

  it("cancels through control and reports the jobs to abort", async () => {
    await pair();
    const o = await authorized();
    const job = ledger!.claimNext()!;
    const res = await call("POST", `/play/v1/objectives/${o.objectiveId}/control`, {
      grant: grant("control", { objectiveId: o.objectiveId, action: "cancel" }),
    });
    expect(res).toMatchObject({ status: 200, json: { state: "cancelled", abort: [job.jobId] } });
  });

  it("pages events with ?once=1 and streams them over SSE from a cursor", async () => {
    await pair();
    await submit();
    const page = await call("GET", "/play/v1/events?after=0&once=1");
    const events = page.json.events as { seq: number; type: string }[];
    expect(events.map((e) => e.type)).toEqual(["grant.accepted", "objective.created"]);
    expect(page.json.lastSeq).toBe(2);
    expect((await call("GET", "/play/v1/events?after=1&once=1")).json.events).toHaveLength(1);
    expect((await call("GET", "/play/v1/events?after=-1&once=1")).status).toBe(400);

    const ctl = new AbortController();
    const res = await fetch(`${base}/play/v1/events?after=1`, {
      headers: { "x-ez-token": TOKEN },
      signal: ctl.signal,
    });
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    const reader = res.body!.getReader();
    let text = "";
    const until = async (needle: string) => {
      while (!text.includes(needle)) {
        const { value, done } = await reader.read();
        if (done) break;
        text += new TextDecoder().decode(value);
      }
    };
    await until("id: 2\n");
    expect(text).not.toContain("id: 1\n");
    await submit(
      proposal({
        revision: "1111111111111111",
        idempotencyKey: "dave:0123456789abcdef:1111111111111111",
      }),
    );
    await until("id: 4\n");
    expect(text).toContain('"type":"objective.created"');
    await until(": keep-alive");
    ctl.abort();
  });

  it("serves artifacts by id with a sniffed type, never outside the artifacts folder", async () => {
    await pair();
    const o = await submit();
    const dir = path.join(playDir, "artifacts", o.objectiveId);
    fs.mkdirSync(dir, { recursive: true });
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(20),
    ]);
    fs.writeFileSync(path.join(dir, "shot.png"), png);
    const art = ledger!.addArtifact({
      name: "shot.png",
      kind: "screenshot",
      bytes: png.length,
      contentType: "image/png",
      jobId: "pj_x",
      objectiveId: o.objectiveId,
    });
    const res = await fetch(`${base}/play/v1/artifacts/${art.id}`, {
      headers: { "x-ez-token": TOKEN },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await res.arrayBuffer()).equals(png)).toBe(true);
    const evil = ledger!.addArtifact({
      name: "../../operators.json",
      kind: "other",
      bytes: 1,
      contentType: "text/plain",
      jobId: "pj_x",
      objectiveId: o.objectiveId,
    });
    expect((await call("GET", `/play/v1/artifacts/${evil.id}`)).status).toBe(404);
    expect((await call("GET", "/play/v1/artifacts/pf_nope")).status).toBe(404);
    // report_evidence's layout: the bytes stored under the artifact's id.
    const stored = ledger!.addArtifact({
      name: "Export screen",
      kind: "screenshot",
      bytes: png.length,
      contentType: "image/png",
      jobId: "pj_x",
      objectiveId: o.objectiveId,
    });
    fs.writeFileSync(path.join(dir, stored.id), png);
    const byId = await fetch(`${base}/play/v1/artifacts/${stored.id}`, {
      headers: { "x-ez-token": TOKEN },
    });
    expect(byId.status).toBe(200);
    expect(Buffer.from(await byId.arrayBuffer()).equals(png)).toBe(true);
    // The listing (all, or one objective's / job's), and a preview served as a link.
    const preview = ledger!.addArtifact({
      name: "Dev server",
      kind: "preview",
      bytes: 0,
      contentType: "text/uri-list",
      url: "http://localhost:5173/",
      caption: "Export page",
      criterionId: "ac1",
      jobId: "pj_y",
      objectiveId: o.objectiveId,
    });
    const list = await call("GET", `/play/v1/artifacts?objectiveId=${o.objectiveId}`);
    expect(list.status).toBe(200);
    expect((list.json.artifacts as { id: string }[]).map((a) => a.id)).toEqual([
      art.id,
      evil.id,
      stored.id,
      preview.id,
    ]);
    expect((await call("GET", "/play/v1/artifacts?jobId=pj_y")).json.artifacts).toEqual([
      expect.objectContaining({
        kind: "preview",
        url: "http://localhost:5173/",
        caption: "Export page",
      }),
    ]);
    const link = await call("GET", `/play/v1/artifacts/${preview.id}`);
    expect(link).toMatchObject({ status: 200, text: "http://localhost:5173/\r\n" });
    expect(link.type).toContain("text/uri-list");
    expect(sniffContentType(Buffer.from("%PDF-1.7"))).toBe("application/pdf");
    expect(sniffContentType(Buffer.from([0, 1, 2, 0xff]))).toBe("application/octet-stream");
  });

  it("lists channels and messages a captain only with a control grant bound to the text", async () => {
    await pair();
    const list = await call("GET", "/play/v1/channels");
    expect(list.json.channels).toEqual([
      { id: "ch1", name: "Export", folders: [], objectiveId: "po_x", archived: false, jobs: 0 },
    ]);
    const text = "Also update the README";
    const subject = { channelId: "ch1", action: "message", textHash: sha256Hex(text) };
    const url = "/play/v1/channels/ch1/message";
    expect(
      await call("POST", url, { text: `${text}.`, grant: grant("control", subject) }),
    ).toMatchObject({
      status: 409,
      json: { error: "mismatch" },
    });
    expect(
      await call("POST", "/play/v1/channels/nope/message", {
        text,
        grant: grant("control", subject),
      }),
    ).toMatchObject({
      status: 404,
    });
    expect(await call("POST", url, { text, grant: grant("control", subject) })).toMatchObject({
      status: 202,
    });
    expect(messages).toEqual([["ch1", text]]);
  });

  it("lists open Play questions and answers them only with a control answer grant", async () => {
    await pair();
    asks.set("s-cap", [
      {
        id: "ask-1",
        questions: [
          {
            id: "which",
            kind: "choice",
            question: "CSV or XLSX?",
            options: [{ label: "CSV", value: "csv" }, { label: "XLSX" }],
          },
        ],
      },
    ]);
    asks.set("s-cod", [
      {
        id: "ask-1",
        questions: [
          {
            id: "approve",
            kind: "confirm",
            question: "Allow the app coder: pushing?",
            detail: "git push",
          },
        ],
      },
    ]);
    requests.sync();
    const list = await call("GET", "/play/v1/requests");
    expect(list.status).toBe(200);
    const open = list.json.requests as { requestId: string; riskyStep: boolean }[];
    expect(open).toHaveLength(2);
    const plain = open.find((r) => !r.riskyStep)!;
    const risky = open.find((r) => r.riskyStep)!;
    expect(plain).toMatchObject({
      channelId: "ch1",
      sessionId: "s-cap",
      role: "captain",
      question: "CSV or XLSX?",
      options: ["csv", "XLSX"],
      askedAt: expect.any(String),
    });
    expect(plain.requestId).toMatch(/^pq_[0-9a-f]{24}$/);
    const opened = ledger!.events(0).events.filter((e) => e.type === "request.opened");
    expect(opened.map((e) => e.data.requestId).sort()).toEqual(
      [plain.requestId, risky.requestId].sort(),
    );

    const answers = { which: "csv" };
    const subject = (over: Record<string, unknown> = {}) => ({
      channelId: "ch1",
      action: "answer",
      requestHash: canonicalHash({ requestId: plain.requestId, answers }),
      ...over,
    });
    const url = `/play/v1/requests/${plain.requestId}/answer`;
    // Bad grants: wrong hash (different answers), wrong channel, wrong action, wrong kind, bad MAC.
    for (const [g, error] of [
      [grant("control", subject({ requestHash: sha256Hex("x") })), "mismatch"],
      [grant("control", subject({ channelId: "ch2" })), "mismatch"],
      [grant("control", subject({ action: "message" })), "mismatch"],
      [grant("decision", subject()), "mismatch"],
      [{ ...grant("control", subject()), mac: "0".repeat(64) }, "bad_mac"],
    ] as const) {
      const res = await call("POST", url, { answers, grant: g });
      expect(res.status).toBe(409);
      expect(res.json.error).toBe(error);
    }
    expect(answered).toEqual([]);
    // Answers must be for the request's questions.
    expect(
      (await call("POST", url, { answers: { nope: "x" }, grant: grant("control", subject()) }))
        .status,
    ).toBe(400);
    // A risky-step confirmation is never answered with an answer grant.
    const riskyAnswers = { approve: "yes" };
    expect(
      await call("POST", `/play/v1/requests/${risky.requestId}/answer`, {
        answers: riskyAnswers,
        grant: grant("control", {
          channelId: "ch1",
          action: "answer",
          requestHash: canonicalHash({ requestId: risky.requestId, answers: riskyAnswers }),
        }),
      }),
    ).toMatchObject({ status: 409, json: { error: "risky_step" } });

    const good = grant("control", subject());
    expect(await call("POST", url, { answers, grant: good })).toMatchObject({
      status: 200,
      json: { ok: true, requestId: plain.requestId, channelId: "ch1" },
    });
    expect(answered).toEqual([["s-cap", "ask-1", { which: "csv" }]]);
    const done = ledger!.events(0).events.filter((e) => e.type === "request.answered");
    expect(done).toHaveLength(1);
    expect(done[0]!.data).toMatchObject({ requestId: plain.requestId, via: "phone" });
    // Replayed grant, and the question is gone.
    expect((await call("POST", url, { answers, grant: good })).status).toBe(404);
    expect(((await call("GET", "/play/v1/requests")).json.requests as unknown[]).length).toBe(1);
    // The risky one closing unanswered → request.closed.
    asks.set("s-cod", []);
    requests.sync();
    expect(ledger!.events(0).events.filter((e) => e.type === "request.closed")).toHaveLength(1);
  });

  it("leaves other urls alone", async () => {
    expect((await call("GET", "/play")).status).toBe(404);
    expect((await call("GET", "/play/v1/nope")).json).toMatchObject({ error: "not_found" });
  });
});
