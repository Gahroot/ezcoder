import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PlayProposal, PlayServiceInfo } from "@prestyj/protocol";
import { mintGrant } from "@prestyj/engine/internal/core/play-ledger-grants.js";
import { expectPrivateEntry } from "@prestyj/engine/internal/test-support/private-file.js";
import { bundleFromSource } from "../test-support/source-bundle.js";
import { playServiceStatus, startPlayServiceDetached, stopPlayService } from "./command.js";
import { readPlayServiceInfo } from "./runtime.js";

// A real sidecar, detached as the persistent Play service, in an isolated HOME.
const SIDECAR_SOURCE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "app-sidecar.ts",
);
let SIDECAR = "";
let home: string;
let playDir: string;
let repo: string;

beforeAll(async () => {
  SIDECAR = await bundleFromSource(SIDECAR_SOURCE);
}, 120_000);

afterAll(() => {
  if (SIDECAR) fs.rmSync(path.dirname(SIDECAR), { recursive: true, force: true });
});

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "ez-play-home-"));
  playDir = path.join(home, ".ezcoder", "play");
  repo = path.join(home, "app");
  fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
});

afterEach(async () => {
  const info = readPlayServiceInfo(playDir);
  if (info) {
    try {
      process.kill(info.pid, "SIGKILL");
    } catch {
      // gone
    }
  }
  await new Promise((r) => setTimeout(r, 200));
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

const env = () => ({ ...process.env, HOME: home, USERPROFILE: home, GG_APP_CWD: home });

const start = () =>
  startPlayServiceDetached({ playDir, entry: [SIDECAR], env: env(), cwd: home, timeoutMs: 90_000 });

async function api(info: PlayServiceInfo, method: string, url: string, body?: unknown) {
  const res = await fetch(`http://127.0.0.1:${info.port}${url}`, {
    method,
    headers: { "x-ez-token": info.token, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

function proposal(): PlayProposal {
  return {
    schema: "dave.objective-proposal/v1",
    proposalId: "0123456789abcdef",
    revision: "fedcba9876543210",
    idempotencyKey: "dave:0123456789abcdef:fedcba9876543210",
    title: "Ship it",
    outcome: "Done",
    basis: "confirmed",
    executable: true,
    targets: [{ path: repo, name: "app", daveProjectId: "u1", role: "primary" }],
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

describe("play-service (detached sidecar, isolated HOME)", () => {
  it("starts once, serves /play/v1, keeps state private, and stops", async () => {
    const first = await start();
    expect(first).toMatchObject({
      ok: true,
      started: true,
      status: { running: true, healthy: true, leaseHolder: true },
    });
    const info = readPlayServiceInfo(playDir)!;
    expect(info).toMatchObject({ schemaVersion: 1, persistent: true });
    expect(info.token.length).toBeGreaterThan(16);
    expectPrivateEntry(path.join(playDir, "service.json"), expect);
    expect(fs.existsSync(path.join(playDir, "engine.lock"))).toBe(true);

    // A second start reports the running one.
    expect(await start()).toMatchObject({ ok: true, started: false, status: { pid: info.pid } });

    expect((await api(info, "GET", "/play/v1/health")).json).toMatchObject({
      leaseHolder: true,
      persistent: true,
      runningJobs: 0,
    });
    const paired = await api(info, "POST", "/play/v1/pair", {});
    const key = paired.json.key as string;
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    const p = proposal();
    const submitted = await api(info, "POST", "/play/v1/objectives", {
      proposal: p,
      grant: mintGrant(key, {
        kind: "plan",
        subject: { idempotencyKey: p.idempotencyKey, proposalRevision: p.revision },
      }),
    });
    expect(submitted).toMatchObject({ status: 201, json: { state: "planning" } });
    const status = await playServiceStatus(playDir);
    expect(status).toMatchObject({ running: true, pid: info.pid, runningJobs: 0 });
    expect(JSON.stringify(status)).not.toContain(info.token);

    expect(await stopPlayService(playDir)).toMatchObject({
      ok: true,
      stopped: true,
      pid: info.pid,
    });
    expect(readPlayServiceInfo(playDir)).toBeNull();
    expect(fs.existsSync(path.join(playDir, "engine.lock"))).toBe(false);
    expect(await playServiceStatus(playDir)).toMatchObject({ running: false });
    expect(await stopPlayService(playDir)).toMatchObject({
      ok: true,
      stopped: false,
      reason: "not_running",
    });

    // The ledger survived the restart.
    const again = await start();
    expect(again.ok).toBe(true);
    const info2 = readPlayServiceInfo(playDir)!;
    const list = await api(info2, "GET", "/play/v1/objectives");
    expect((list.json.objectives as unknown[]).length).toBe(1);
    await stopPlayService(playDir);
  }, 180_000);

  it("replaces a stale service.json and lock left by a dead process", async () => {
    fs.mkdirSync(playDir, { recursive: true });
    const dead = 2 ** 22 + 4321;
    fs.writeFileSync(
      path.join(playDir, "service.json"),
      JSON.stringify({
        schemaVersion: 1,
        pid: dead,
        port: 1,
        token: "old",
        version: "0",
        startedAt: "x",
      }),
    );
    fs.writeFileSync(
      path.join(playDir, "engine.lock"),
      JSON.stringify({
        pid: dead,
        startedAt: "2020-01-01T00:00:00.000Z",
        hostname: os.hostname(),
        acquiredAt: "x",
      }),
    );
    expect(await playServiceStatus(playDir)).toMatchObject({ running: false });
    const out = await start();
    expect(out).toMatchObject({ ok: true, started: true });
    const info = readPlayServiceInfo(playDir)!;
    expect(info.pid).not.toBe(dead);
    expect(info.token).not.toBe("old");
    await stopPlayService(playDir);
  }, 180_000);
});

describe("play-service stop guard", () => {
  it("refuses to stop while jobs run (without --force), never signalling the process", async () => {
    const http = await import("node:http");
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          version: "x",
          schemaVersion: 1,
          leaseHolder: true,
          runningJobs: 2,
          pid: process.pid,
        }),
      );
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    fs.mkdirSync(playDir, { recursive: true });
    fs.writeFileSync(
      path.join(playDir, "service.json"),
      JSON.stringify({
        schemaVersion: 1,
        pid: process.pid,
        port,
        token: "t",
        version: "x",
        startedAt: "x",
      }),
    );
    try {
      expect(await stopPlayService(playDir)).toEqual({
        ok: false,
        error: "jobs_running",
        runningJobs: 2,
        pid: process.pid,
      });
      expect(readPlayServiceInfo(playDir)?.pid).toBe(process.pid);
    } finally {
      fs.rmSync(path.join(playDir, "service.json"));
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    }
  });
});
