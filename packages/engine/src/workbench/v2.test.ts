import { execFile } from "node:child_process";
import { createHmac } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  callWorkbenchAction,
  checkWorkbenchCatalog,
  listAppActions,
  runWorkbenchWorkflow,
  startWorkbenchSession,
  syncWorkbenchCatalog,
  workbenchDoctor,
} from "./app-actions.js";
import { clearAppCatalogCache, fetchAppCatalog } from "./client.js";
import { readWorkbenchEvidence } from "./evidence.js";
import { evaluateExpectations, interpolate, validateJsonSchema } from "./expect.js";
import { listSessions, endSession } from "./local.js";
import { createV2App, listen } from "./__fixtures__/v2-app.js";

const KEY = "k".repeat(40);
let app: ReturnType<typeof createV2App>;
let url: string;
let cwd: string;

beforeAll(async () => {
  app = createV2App();
  url = await listen(app.server);
});
afterAll(() => new Promise<void>((resolve) => app.server.close(() => resolve())));
beforeEach(async () => {
  vi.stubEnv("EZ_WORKBENCH_SANDBOX_KEY", KEY);
  vi.stubEnv("NODE_ENV", "test");
  clearAppCatalogCache();
  cwd = await fs.mkdtemp(path.join(os.tmpdir(), "ez-wb-v2-"));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(cwd, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const hmac = (message: string) => createHmac("sha256", KEY).update(message).digest("hex");
const challenge = "ab".repeat(16);

async function login(session = "dev", user = "ada") {
  return startWorkbenchSession({
    cwd,
    name: session,
    url,
    login: "auth.login",
    input: { user, password: "secret" },
  });
}

describe("Workbench v2 protocol and attestation", () => {
  it("serves an attested catalog to a client that proves the key", async () => {
    const catalog = await fetchAppCatalog(url);
    expect(catalog).toMatchObject({ protocol: 2, app: "notes-fixture" });
    expect(catalog.actions.map((a) => a.name)).toEqual(["auth.login", "notes.add", "notes.list"]);
    expect(catalog.actions[1]).toMatchObject({ kind: "command", auth: "session" });
    // ETag revalidation returns the cached catalog.
    expect((await fetchAppCatalog(url)).hash).toBe(catalog.hash);
  });

  it("refuses unsigned or wrongly signed requests and signs its own answer", async () => {
    const base = `${url}/.well-known/ez-workbench?challenge=${challenge}`;
    const unsigned = await fetch(base);
    expect(unsigned.status).toBe(401);
    expect(unsigned.headers.get("x-ez-workbench-sandbox")).toBeNull();
    const wrong = await fetch(base, { headers: { "x-ez-workbench-client": "0".repeat(64) } });
    expect(wrong.status).toBe(401);
    const signed = await fetch(base, {
      headers: { "x-ez-workbench-client": hmac(`ez-workbench:v2:client:${challenge}`) },
    });
    expect(signed.status).toBe(200);
    expect(signed.headers.get("x-ez-workbench-sandbox")).toBe(hmac(`ez-workbench:v2:${challenge}`));
  });

  it("rejects a server that signs with a different key", async () => {
    const other = createV2App({ env: { EZ_WORKBENCH_SANDBOX_KEY: KEY, NODE_ENV: "test" } });
    const otherUrl = await listen(other.server);
    try {
      vi.stubEnv("EZ_WORKBENCH_SANDBOX_KEY", "z".repeat(40));
      await expect(fetchAppCatalog(otherUrl)).rejects.toMatchObject({ code: "attestation" });
    } finally {
      other.server.close();
    }
  });

  it("refuses in production and without a long key on both sides", async () => {
    vi.stubEnv("NODE_ENV", "production");
    await expect(fetchAppCatalog(url)).rejects.toMatchObject({ code: "sandbox" });
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("EZ_WORKBENCH_SANDBOX_KEY", "short");
    await expect(fetchAppCatalog(url)).rejects.toMatchObject({ code: "sandbox" });
    for (const env of [
      { NODE_ENV: "production", EZ_WORKBENCH_SANDBOX_KEY: KEY },
      { NODE_ENV: "development", EZ_WORKBENCH_SANDBOX_KEY: "short" },
      { NODE_ENV: "development" },
    ]) {
      const refusing = createV2App({ env });
      const refusingUrl = await listen(refusing.server);
      try {
        vi.stubEnv("EZ_WORKBENCH_SANDBOX_KEY", KEY);
        await expect(fetchAppCatalog(refusingUrl)).rejects.toMatchObject({ code: "attestation" });
        const raw = await fetch(`${refusingUrl}/.well-known/ez-workbench?challenge=${challenge}`, {
          headers: { "x-ez-workbench-client": hmac(`ez-workbench:v2:client:${challenge}`) },
        });
        expect(raw.status).toBe(env.NODE_ENV === "production" ? 404 : 503);
      } finally {
        refusing.server.close();
      }
    }
  });
});

describe("Workbench v2 calls, sessions and state", () => {
  it("validates input client-side and server-side with structured errors", async () => {
    const local = await callWorkbenchAction({ cwd, url, name: "auth.login", input: { user: "" } });
    expect(local).toMatchObject({ ok: false, proof: "failed", sent: false });
    expect(local.error?.code).toBe("validation");
    expect(local.error?.issues?.map((i) => i.path).sort()).toEqual(["/password", "/user"]);
    // Bypass the client to prove the server enforces the same schema.
    const res = await fetch(
      `${url}/.well-known/ez-workbench/actions/auth.login?challenge=${challenge}`,
      {
        method: "POST",
        headers: { "x-ez-workbench-client": hmac(`ez-workbench:v2:client:${challenge}`) },
        body: JSON.stringify({ input: { user: 1 } }),
      },
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ ok: false, error: { code: "validation" } });
    const unknown = await callWorkbenchAction({ cwd, url, name: "notes.ad" });
    expect(unknown.error?.message).toContain("notes.add");
  });

  it("needs a session, logs in through a cookie, reuses it and lets a query read a command", async () => {
    const anonymous = await callWorkbenchAction({ cwd, url, name: "notes.list", input: {} });
    expect(anonymous).toMatchObject({ ok: false, status: 401, error: { code: "unauthorized" } });

    const started = await login();
    expect(started).toMatchObject({ ok: true, proof: "direct", cookies: ["sid"] });
    expect(JSON.stringify(started)).not.toContain("t1xada");
    const file = path.join(cwd, ".ezcoder/workbench/sessions/dev.json");
    if (process.platform !== "win32") expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
    expect(await listSessions(cwd)).toMatchObject([{ name: "dev", cookies: 1 }]);

    const add = await callWorkbenchAction({
      cwd,
      url,
      session: "dev",
      name: "notes.add",
      input: { text: "hello" },
      expect: ['/text == "hello"', "/id exists"],
    });
    expect(add).toMatchObject({ ok: true, proof: "direct", kind: "command" });
    expect(add.diagnostics?.logs).toEqual(["adding for ada"]);
    expect(app.service.notes.at(-1)).toMatchObject({ owner: "ada", text: "hello" });
    // The UI route sees the same state through the same service and session.
    const html = await (await fetch(url, { headers: { cookie: "sid=t1xada" } })).text();
    expect(html).toContain("<li>hello</li>");

    const state = await callWorkbenchAction({
      cwd,
      url,
      session: "dev",
      name: "notes.list",
      input: {},
      queryOnly: true,
      expect: ["/items length== 1", '/items/0/text == "hello"'],
    });
    expect(state).toMatchObject({ ok: true, proof: "direct" });

    const failing = await callWorkbenchAction({
      cwd,
      url,
      session: "dev",
      name: "notes.list",
      input: {},
      expect: ["/items length== 3"],
    });
    expect(failing).toMatchObject({ ok: false, proof: "failed", sent: true });
    expect(failing.expectations).toEqual([
      { expect: "/items length== 3", ok: false, actual: [expect.anything()] },
    ]);

    const refused = await callWorkbenchAction({
      cwd,
      url,
      session: "dev",
      name: "notes.add",
      input: { text: "x" },
      queryOnly: true,
    });
    expect(refused).toMatchObject({ ok: false, sent: false, error: { code: "forbidden" } });

    const conflict = await callWorkbenchAction({
      cwd,
      url,
      session: "dev",
      name: "notes.add",
      input: { text: "taken" },
    });
    expect(conflict).toMatchObject({ ok: false, status: 409, error: { code: "conflict" } });

    const runs = await fs.readdir(path.join(cwd, ".ezcoder/workbench/runs"));
    expect(runs.some((f) => f.endsWith(".jsonl"))).toBe(true);
    expect(await endSession(cwd, "dev")).toBe(true);
    expect(await listSessions(cwd)).toEqual([]);
  });

  it("rejects a bad login without saving a session", async () => {
    const bad = await startWorkbenchSession({
      cwd,
      name: "bad",
      url,
      login: "auth.login",
      input: { user: "ada", password: "nope" },
    });
    expect(bad).toMatchObject({ ok: false, error: { code: "unauthorized" } });
    expect(await listSessions(cwd)).toEqual([]);
  });
});

describe("Workbench v2 workflows", () => {
  it("runs calls with saved vars and asserts; direct parts never count as a journey", async () => {
    await login("dev", "bob");
    const result = await runWorkbenchWorkflow({
      cwd,
      url,
      session: "dev",
      workflow: {
        steps: [
          { call: "notes.add", input: { text: "first" }, save: "note" },
          {
            call: "notes.add",
            input: { text: "after ${note.id}" },
            expect: ['/text contains "after"'],
          },
          { call: "notes.list", input: {}, save: "list" },
          { assert: ["/list/items length== 2", '/note/text == "first"'] },
        ],
      },
    });
    expect(result.ok).toBe(true);
    expect(app.service.notes.at(-1)?.text).toMatch(/^after \d+$/);
    expect(result.parts).toEqual([{ part: "direct", steps: [1, 2, 3, 4], proof: "direct" }]);
    expect(result.summary).toMatchObject({ journey: false, proofs: ["direct"], browserParts: 0 });

    const failed = await runWorkbenchWorkflow({
      cwd,
      url,
      session: "dev",
      workflow: {
        steps: [
          { call: "notes.list", input: {}, save: "l" },
          { assert: "/l/items length== 99" },
          { call: "notes.list", input: {} },
        ],
      },
    });
    expect(failed).toMatchObject({ ok: false, summary: { ran: 2, journey: false } });
  });

  it("sends {} for a call step without input, like the call command", async () => {
    await login("dev", "bob");
    const result = await runWorkbenchWorkflow({
      cwd,
      url,
      session: "dev",
      workflow: { steps: [{ call: "notes.list", save: "list" }, { assert: "/list/items exists" }] },
    });
    expect(result).toMatchObject({ ok: true, summary: { journey: false, proofs: ["direct"] } });
  });

  it("reports browser parts with their own proof and counts only a ui-journey part", async () => {
    await login();
    const runBatch = vi
      .fn()
      .mockResolvedValue({ ok: true, proof: "ui-journey", steps: [{ ok: true }] });
    const result = await runWorkbenchWorkflow({
      cwd,
      url,
      session: "dev",
      runBatch,
      workflow: {
        steps: [
          { call: "notes.add", input: { text: "ui" }, save: "n" },
          {
            browser: [
              { op: "open", path: "/" },
              { op: "assert", target: { text: "${n.text}" } },
            ],
          },
        ],
      },
    });
    expect(runBatch.mock.calls[0]![0].input.steps[1].target.text).toBe("ui");
    expect(result.parts).toEqual([
      { part: "direct", steps: [1], proof: "direct" },
      { part: "browser", steps: [2], proof: "ui-journey" },
    ]);
    expect(result.summary.journey).toBe(true);
    runBatch.mockResolvedValue({ ok: true, proof: "observation", steps: [{ ok: true }] });
    const observed = await runWorkbenchWorkflow({
      cwd,
      url,
      runBatch,
      workflow: { steps: [{ browser: [{ op: "open", path: "/" }] }] },
    });
    expect(observed.summary.journey).toBe(false);
  });

  it("loads named workflows from .ezcoder/workbench/workflows", async () => {
    await fs.mkdir(path.join(cwd, ".ezcoder/workbench/workflows"), { recursive: true });
    await fs.writeFile(
      path.join(cwd, ".ezcoder/workbench/workflows/smoke.json"),
      JSON.stringify({ steps: [{ call: "notes.list", input: {} }] }),
    );
    const anon = await runWorkbenchWorkflow({ cwd, url, workflow: "smoke" });
    expect(anon).toMatchObject({ ok: false, workflow: "smoke" });
  });
});

describe("Workbench v2 catalog drift and doctor", () => {
  it("syncs appActions as catalog v2, keeps UI actions and detects drift", async () => {
    await fs.mkdir(path.join(cwd, ".ezcoder"));
    const catalogFile = path.join(cwd, ".ezcoder/workbench.json");
    const ui = { save: { op: "click", target: { role: "button", name: "Save" } } };
    await fs.writeFile(catalogFile, JSON.stringify({ version: 1, actions: ui }));
    expect(await checkWorkbenchCatalog({ cwd, url })).toMatchObject({ ok: false, synced: false });
    const sync = await syncWorkbenchCatalog({ cwd, url });
    expect(sync.added).toEqual(["auth.login", "notes.add", "notes.list"]);
    const saved = JSON.parse(await fs.readFile(catalogFile, "utf8"));
    expect(saved).toMatchObject({ version: 2, actions: ui });
    expect(Object.keys(saved.appActions)).toEqual(["auth.login", "notes.add", "notes.list"]);
    expect(await checkWorkbenchCatalog({ cwd, url })).toMatchObject({ ok: true, drift: false });
    expect(await listAppActions({ cwd })).toMatchObject({ source: "catalog" });

    const changed = createV2App({ extraActions: true });
    const changedUrl = await listen(changed.server);
    try {
      saved.appActions["notes.add"].input.properties.text.maxLength = 10;
      delete saved.appActions["auth.login"];
      await fs.writeFile(catalogFile, JSON.stringify(saved));
      const drift = await checkWorkbenchCatalog({ cwd, url: changedUrl });
      expect(drift).toMatchObject({
        ok: false,
        added: ["auth.login", "notes.count"],
        removed: [],
        changed: [{ name: "notes.add", fields: ["input"] }],
      });
      const doctor = await workbenchDoctor({ cwd, url: changedUrl });
      expect(doctor.checks.find((c) => c.check === "catalog")?.status).toBe("fail");
    } finally {
      changed.server.close();
    }
  });

  it("doctor explains missing keys and adapters", async () => {
    vi.stubEnv("EZ_WORKBENCH_SANDBOX_KEY", "");
    const doctor = await workbenchDoctor({ cwd, url });
    expect(doctor.ok).toBe(false);
    expect(doctor.checks.map((c) => [c.check, c.status])).toEqual([
      ["adapter", "fail"],
      ["key", "fail"],
      ["catalog", "skip"],
    ]);
    vi.stubEnv("EZ_WORKBENCH_SANDBOX_KEY", KEY);
    const ok = await workbenchDoctor({ cwd, url });
    expect(ok.checks.filter((c) => c.status === "fail")).toEqual([]);
  });
});

describe("Workbench v2 helpers", () => {
  it("validates the schema subset, expectations and interpolation", () => {
    const schema = {
      type: "object",
      properties: {
        n: { type: "integer", minimum: 1 },
        s: { type: "string", pattern: "^a", enum: ["ab", "ac"] },
        l: { type: "array", items: { type: "number" }, maxItems: 1 },
      },
      required: ["n"],
      additionalProperties: false,
    };
    expect(
      validateJsonSchema(schema, { n: 0, s: "b", l: [1, "x"], z: 1 }).map((i) => i.path),
    ).toEqual(["/n", "/s", "/s", "/l", "/l/1", "/z"]);
    expect(validateJsonSchema(schema, { n: 2, s: "ab" })).toEqual([]);
    const subject = { a: [1, 2], b: { c: "hello" }, n: 5 };
    expect(
      evaluateExpectations(subject, [
        "/a length== 2",
        '/b/c contains "ell"',
        "/n > 4",
        "/n < 6",
        "/b != null",
        "/x exists",
      ]).map((e) => e.ok),
    ).toEqual([true, true, true, true, true, false]);
    expect(() => evaluateExpectations(subject, ["a == 1"])).toThrow(/pointer/);
    expect(() => evaluateExpectations(subject, ["/a == hello"])).toThrow(/JSON/);
    expect(interpolate({ id: "${v.id}", s: "n=${v/id}" }, { v: { id: 3 } })).toEqual({
      id: 3,
      s: "n=3",
    });
    expect(() => interpolate("${nope}", {})).toThrow(/Unknown/);
  });

  it("keeps old evidence readable and accepts direct proof", () => {
    const old = [{ proof: "ui-journey", origin: "http://127.0.0.1:1", screenshots: [] }];
    expect(readWorkbenchEvidence(old)).toEqual(old);
    const direct = [
      { proof: "direct", origin: "http://127.0.0.1:1", screenshots: [], actions: ["a"] },
    ];
    expect(readWorkbenchEvidence(direct)).toEqual(direct);
  });
});

describe("Workbench v2 templates", () => {
  it("typecheck with and without Node types", async () => {
    const tsc = path.join(import.meta.dirname, "../../node_modules/typescript/bin/tsc");
    const dir = path.join(import.meta.dirname, "../../assets/workbench");
    for (const config of ["tsconfig.json", "tsconfig.edge.json"])
      await promisify(execFile)(process.execPath, [tsc, "-p", path.join(dir, config)]);
  }, 60_000);
});

describe("compactCallResult (agent output size)", () => {
  it("drops the output when every expectation passed, keeps everything on failure", async () => {
    const { compactCallResult } = await import("./app-actions.js");
    const base = {
      ok: true,
      proof: "direct" as const,
      action: "todos.list",
      sent: true,
      durationMs: 4,
    };
    const big = { items: Array.from({ length: 50 }, (_, i) => ({ id: i, title: `t${i}` })) };
    const passed = compactCallResult(
      { ...base, output: big, expectations: [{ expect: "/items length== 50", ok: true }] as never },
      (v) => v,
    );
    expect(passed).not.toHaveProperty("output");
    expect((passed as { expectations?: string }).expectations).toBe("1 passed");
    expect(JSON.stringify(passed).length).toBeLessThan(120);
    const failed = compactCallResult(
      {
        ...base,
        ok: false,
        proof: "failed",
        output: big,
        expectations: [{ expect: "/items length== 2", ok: false, actual: 50 }] as never,
      },
      (v) => v,
    );
    expect(failed).toHaveProperty("output");
    expect(failed.failedExpectations).toHaveLength(1);
    // No expectations: the output is the answer.
    expect(compactCallResult({ ...base, output: big }, (v) => v)).toHaveProperty("output");
  });
});
