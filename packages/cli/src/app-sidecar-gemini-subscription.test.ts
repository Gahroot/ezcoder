import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import type {
  GeminiConfirmation,
  GeminiPreview,
  GeminiState,
  GeminiTarget,
} from "@prestyj/protocol";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createGeminiHandoffs } from "./app-sidecar/gemini-subscription-handoff.js";
import { fakeAgy } from "@prestyj/engine/internal/core/antigravity/__fixtures__/fake-agy.js";
import { bundleFromSource } from "./test-support/source-bundle.js";

const remove = { recursive: true, force: true, maxRetries: 10, retryDelay: 100 } as const;
const summary = "Use only this reviewed handoff.";
const reviewed = { path: "notes.txt", text: "Reviewed fixture bytes\n" };
const auth = JSON.stringify({
  gemini: { accessToken: "legacy-gemini-token", refreshToken: "legacy-refresh", expiresAt: 1 },
  "gemini-api": { accessToken: "test-ai-studio-key", refreshToken: "", expiresAt: 0 },
});
let sidecar = "";
let root = "";
let home: string;
let checkout: string;
let authPath: string;
let records: string;
let base: string;
let token: string;
let daemon: ChildProcess | undefined;
const openSessions = new Set<string>();
const streams: AbortController[] = [];

beforeAll(async () => {
  const bundled = await bundleFromSource(
    fileURLToPath(new URL("./app-sidecar.ts", import.meta.url)),
  );
  sidecar = path.join(path.dirname(bundled), "with-gemini-fixture.mjs");
  await fs.writeFile(
    sidecar,
    `await import(${JSON.stringify(pathToFileURL(bundled).href)});\nawait import(${JSON.stringify(new URL("./test-support/gemini-fetch.mjs", import.meta.url).href)});\n`,
  );
}, 60_000);

afterAll(async () => {
  if (sidecar) await fs.rm(path.dirname(sidecar), remove);
});

async function request(method: string, route: string, session?: string, body?: unknown) {
  return fetch(`${base}${route}`, {
    method,
    headers: {
      "x-ez-token": token,
      ...(session ? { "x-ez-session": session } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
}

async function json<T>(method: string, route: string, session?: string, body?: unknown) {
  const response = await request(method, route, session, body);
  const data: unknown = await response.json();
  expect(response.status, `${method} ${route}: ${JSON.stringify(data)}`).toBe(200);
  return data as T;
}

async function startDaemon(bin: string) {
  token = randomUUID();
  const inheritedPath = Object.entries(process.env).find(
    ([key]) => key.toUpperCase() === "PATH",
  )?.[1];
  const child = spawn(process.execPath, [sidecar], {
    cwd: checkout,
    env: {
      PATH: [bin, inheritedPath].filter(Boolean).join(path.delimiter),
      SystemRoot: process.env.SystemRoot,
      ComSpec: process.env.ComSpec,
      HOME: home,
      USERPROFILE: home,
      GG_APP_CWD: checkout,
      GG_APP_PORT: "0",
      GG_APP_TOKEN: token,
      GEMINI_API_KEY: "must-not-reach-acp",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  daemon = child;
  child.stderr.resume();
  base = await new Promise<string>((resolve, reject) => {
    const lines = createInterface({ input: child.stdout });
    const timer = setTimeout(() => reject(new Error("Fixture daemon did not listen")), 30_000);
    child.once("error", reject);
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Fixture daemon exited (${code})`));
    });
    lines.on("line", (line) => {
      const match = /^GG_APP_LISTENING (\d+) (\S+)$/.exec(line);
      if (!match) return;
      clearTimeout(timer);
      if (match[2] !== token) reject(new Error("Fixture daemon returned the wrong token"));
      else resolve(`http://127.0.0.1:${match[1]}`);
    });
  });
}

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "ez-gemini-sidecar-")));
  home = path.join(root, "home");
  checkout = path.join(root, "project");
  const bin = path.join(root, "bin");
  authPath = path.join(home, ".ezcoder", "auth.json");
  records = path.join(home, ".ezcoder", "gemini-subscription");
  for (const dir of [path.dirname(authPath), checkout, bin])
    await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(authPath, auth);
  await fs.writeFile(
    path.join(home, ".ezcoder", "settings.json"),
    JSON.stringify({ autoCompact: false }),
  );
  const node = await fakeAgy(checkout, "parallel-permissions");
  // The client's real PATH lookup finds Node, which runs the local fixture named acp.
  if (process.platform === "win32") await fs.copyFile(node, path.join(bin, "agy.exe"));
  else await fs.symlink(node, path.join(bin, "agy"));
  await fs.writeFile(path.join(checkout, reviewed.path), reviewed.text);
  await fs.writeFile(path.join(checkout, "unselected.txt"), "must never be copied");
  await startDaemon(bin);
}, 40_000);

afterEach(async () => {
  for (const controller of streams.splice(0)) controller.abort();
  await Promise.allSettled([...openSessions].map((id) => close(id)));
  openSessions.clear();
  if (daemon && daemon.exitCode === null && daemon.signalCode === null) {
    const child = daemon;
    await new Promise<void>((resolve) => {
      child.once("close", () => resolve());
      child.kill("SIGKILL");
    });
  }
  daemon = undefined;
  if (root) await fs.rm(root, remove);
}, 30_000);

async function open(cwd: string, target?: GeminiTarget, sessionPath?: string) {
  const response = await json<{ sessionId: string; sessionPath: string | null; cwd: string }>(
    "POST",
    "/session",
    undefined,
    { mode: "code", cwd, target, sessionPath },
  );
  openSessions.add(response.sessionId);
  return response;
}

async function close(id: string) {
  await json("DELETE", `/session/${id}`);
  openSessions.delete(id);
}

async function events(id: string) {
  const controller = new AbortController();
  streams.push(controller);
  const response = await fetch(`${base}/events?session=${id}`, {
    headers: { "x-ez-token": token },
    signal: controller.signal,
  });
  expect(response.status).toBe(200);
  const frames: { type: string; data: GeminiState }[] = [];
  void (async () => {
    let buffer = "";
    for await (const text of response.body!.pipeThrough(new TextDecoderStream())) {
      buffer += text;
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines)
        if (line.startsWith("data: ")) frames.push(JSON.parse(line.slice(6)));
    }
  })().catch((error: unknown) => {
    if (!controller.signal.aborted) throw error;
  });
  return frames;
}

const poll = { timeout: 15_000, interval: 25 };
const target = { kind: "gemini-subscription" } as const;
const preview = (source: string, files = [reviewed.path]) =>
  json<GeminiPreview>("POST", "/gemini/preview", source, { summary, files });
const confirm = (source: string, draft: GeminiPreview) =>
  json<GeminiConfirmation>("POST", "/gemini/confirm", source, { id: draft.id, cwd: draft.cwd });
const state = (session: string) => json<GeminiState>("GET", "/state", session);
const rpc = async () =>
  (await fs.readFile(path.join(checkout, "acp-rpc.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { method?: string; params?: unknown });
async function assertNoChild() {
  for (const file of ["acp-spawned", "acp-rpc.jsonl"]) {
    await expect(fs.stat(path.join(checkout, file))).rejects.toMatchObject({ code: "ENOENT" });
  }
}

async function ready(session: string) {
  await vi.waitFor(async () => expect((await state(session)).status).toBe("auth_required"), poll);
  await json("POST", "/gemini/sign-in", session);
  return vi.waitFor(async () => {
    const current = await state(session);
    expect(current.status).toBe("ready");
    expect(current.record).toEqual(expect.any(String));
    return current;
  }, poll);
}

describe("desktop Gemini subscription sessions", () => {
  it("opens the reviewed checkout, sends only on explicit Send, and restores without touching the source", async () => {
    const source = await open(checkout);
    expect(source.sessionPath).toEqual(expect.any(String));
    const sourceEvents = await events(source.sessionId);
    await json("POST", "/model", source.sessionId, { model: "gemini-4-neon" });
    expect(
      (await request("POST", "/prompt", source.sessionId, { text: "Native history stays local." }))
        .status,
    ).toBe(202);
    await vi.waitFor(
      () => expect(sourceEvents.some(({ type }) => type === "run_end")).toBe(true),
      poll,
    );
    const sourceBytes = await vi.waitFor(async () => {
      const bytes = await fs.readFile(source.sessionPath!);
      expect(bytes.toString()).toContain('"kind":"run_finished"');
      return bytes;
    }, poll);
    expect(sourceBytes.toString()).toContain("Native history stays local.");
    const sourceState = () => json<{ model: string }>("GET", "/state", source.sessionId);
    expect(await sourceState()).toMatchObject({ model: "gemini-4-neon" });

    expect(await json("POST", "/gemini/files", source.sessionId, { query: "notes" })).toMatchObject(
      {
        cwd: checkout,
        files: [{ path: reviewed.path }],
      },
    );
    const abandoned = await preview(source.sessionId);
    expect(abandoned).toMatchObject({ cwd: checkout, summary, files: [reviewed] });
    // Cancelling in the GUI discards the preview locally; no follow-up request is made.
    await assertNoChild();
    const draft = await preview(source.sessionId);
    expect(
      (
        await request("POST", "/gemini/confirm", source.sessionId, {
          id: abandoned.id,
          cwd: checkout,
        })
      ).status,
    ).toBe(409);
    const approved = await confirm(source.sessionId, draft);
    await assertNoChild();
    await fs.writeFile(path.join(checkout, reviewed.path), "Modified after review\n");

    const linked = await open(approved.cwd, { ...target, launch: approved.launch });
    expect(linked).toMatchObject({ cwd: checkout, sessionPath: null });
    const linkedEvents = await events(linked.sessionId);
    const linkedState = await ready(linked.sessionId);
    const record = linkedState.record!;
    expect(linkedState).toMatchObject({
      cwd: checkout,
      source: { cwd: checkout, sessionPath: source.sessionPath },
      draft,
    });
    expect(linkedEvents.some(({ type }) => type === "gemini_state")).toBe(true);
    expect(sourceEvents.some(({ type }) => type === "gemini_state")).toBe(false);
    const before = await rpc();
    expect(before).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          method: "session/new",
          params: { cwd: checkout, mcpServers: [] },
        }),
      ]),
    );
    expect(
      before.some(({ method }) => method === "session/prompt" || method === "session/load"),
    ).toBe(false);
    const pid = Number((await fs.readFile(path.join(checkout, "acp-spawned"), "utf8")).trim());
    expect(pid).toBeGreaterThan(0);
    expect(() => process.kill(pid, 0)).not.toThrow();
    expect(
      (await request("POST", "/prompt", linked.sessionId, { text: "not the reviewed draft" }))
        .status,
    ).toBe(409);
    expect(
      (
        await request("POST", "/session", undefined, {
          cwd: checkout,
          target: { ...target, launch: approved.launch },
        })
      ).status,
    ).toBe(409);
    expect((await request("GET", "/models", linked.sessionId)).status).toBe(404);
    expect(await rpc()).toEqual(before);

    await json("POST", "/prompt", linked.sessionId, { sendDraft: true, promptId: "123" });
    const permission = await vi.waitFor(async () => {
      const current = await state(linked.sessionId);
      expect(current.permission?.title).toBe("Read fixture");
      return current.permission!;
    }, poll);
    expect(permission.details).not.toContain("must-not-reach-acp");
    expect(permission.details).toContain("[REDACTED]");
    await vi.waitFor(() => expect(linkedEvents.at(-1)?.data.permission).toEqual(permission), poll);
    await json("POST", "/gemini/permission", linked.sessionId, {
      id: permission.id,
      option: "yes",
    });
    const next = await vi.waitFor(async () => {
      const current = await state(linked.sessionId);
      expect(current.permission?.id).toBeGreaterThan(permission.id);
      return current.permission!;
    }, poll);
    await json("POST", "/gemini/permission", linked.sessionId, { id: next.id, option: "yes" });
    await vi.waitFor(
      () => expect(linkedEvents.at(-1)?.data).toMatchObject({ busy: false, promptId: "123" }),
      poll,
    );
    expect(
      (await state(linked.sessionId)).transcript.filter(({ type }) => type === "tool"),
    ).toEqual([
      expect.objectContaining({ id: "read", title: "Read fixture", status: "completed" }),
    ]);
    expect((await request("POST", "/prompt", linked.sessionId, { sendDraft: true })).status).toBe(
      409,
    );
    const expectedText = `${summary}\n\nSelected files (path and text):\n${JSON.stringify([reviewed])}`;
    expect((await rpc()).filter(({ method }) => method === "session/prompt")).toEqual([
      expect.objectContaining({
        params: { sessionId: "fake-acp-session", prompt: [{ type: "text", text: expectedText }] },
      }),
    ]);
    expect(linkedEvents.at(-1)?.data.transcript).toContainEqual({
      type: "user",
      text: expectedText,
    });
    expect(
      linkedEvents
        .at(-1)
        ?.data.transcript.some((line) => "text" in line && line.text.includes("allowed ✓")),
    ).toBe(true);

    const recordFile = path.join(records, `${record}.json`);
    const recordBytes = await fs.readFile(recordFile, "utf8");
    expect(JSON.parse(recordBytes)).toEqual({
      version: 1,
      cwd: checkout,
      sessionId: "fake-acp-session",
      source: linkedState.source,
    });
    expect(await fs.readdir(records)).toEqual([`${record}.json`]);
    await close(linked.sessionId);
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), poll);
    expect(await sourceState()).toMatchObject({ model: "gemini-4-neon" });
    expect(
      (await request("POST", "/session", undefined, { cwd: home, target: { ...target, record } }))
        .status,
    ).toBe(409);
    const reopened = await open(checkout, { ...target, record });
    expect(await ready(reopened.sessionId)).toMatchObject({
      record,
      source: linkedState.source,
      transcript: [
        { type: "user", text: expectedText },
        { type: "text", text: "allowed ✓" },
      ],
    });
    expect((await state(reopened.sessionId)).draft).toBeUndefined();
    expect((await rpc()).filter(({ method }) => method === "session/load")).toContainEqual(
      expect.objectContaining({
        params: { cwd: checkout, sessionId: "fake-acp-session", mcpServers: [] },
      }),
    );
    expect((await rpc()).filter(({ method }) => method === "session/prompt")).toHaveLength(1);
    // Reconnecting the same window replaces its old replay, rather than duplicating it.
    await json("POST", "/prompt", reopened.sessionId, { text: "exit" });
    await vi.waitFor(
      async () =>
        expect(await state(reopened.sessionId)).toMatchObject({ status: "closed", busy: false }),
      poll,
    );
    await json("POST", "/gemini/reconnect", reopened.sessionId);
    expect((await ready(reopened.sessionId)).transcript).toEqual([
      { type: "user", text: expectedText },
      { type: "text", text: "allowed ✓" },
    ]);
    expect((await rpc()).filter(({ method }) => method === "session/prompt")).toHaveLength(2);
    expect(await fs.readFile(recordFile, "utf8")).toBe(recordBytes);
    expect(await fs.readFile(authPath, "utf8")).toBe(auth);
    expect(await fs.readFile(source.sessionPath!)).toEqual(sourceBytes);
    await close(source.sessionId);
    const native = await open(checkout, undefined, source.sessionPath!);
    expect(native.sessionPath).toBe(source.sessionPath);
    expect(JSON.stringify(await json("GET", "/history", native.sessionId))).toContain(
      "Native history stays local.",
    );
  }, 90_000);

  it("refuses unapproved files, unrelated sources, wrong checkouts and stale launch references without spawning", async () => {
    const source = await open(checkout);
    const other = await open(checkout);
    await fs.writeFile(path.join(home, "outside.txt"), "outside");
    await fs.writeFile(path.join(checkout, ".env"), "ENV=fixture");
    await fs.writeFile(path.join(checkout, "binary.txt"), Buffer.from([0, 1, 2]));
    await fs.writeFile(path.join(checkout, "too-big.txt"), "a".repeat(8193));
    await fs.writeFile(path.join(checkout, "looks-safe.txt"), "password = fixture");
    expect(
      (
        await request("POST", "/gemini/preview", source.sessionId, {
          summary: "Accidental must-not-reach-acp",
          files: [],
        })
      ).status,
    ).toBe(400);
    await fs.link(path.join(home, "outside.txt"), path.join(checkout, "hard-link.txt"));
    if (process.platform !== "win32") {
      await fs.symlink(path.join(home, "outside.txt"), path.join(checkout, "soft-link.txt"));
    }
    for (const file of [
      "../home/outside.txt",
      ".env",
      "binary.txt",
      "too-big.txt",
      "looks-safe.txt",
      "hard-link.txt",
      ...(process.platform === "win32" ? [] : ["soft-link.txt"]),
    ]) {
      expect(
        (await request("POST", "/gemini/preview", source.sessionId, { summary, files: [file] }))
          .status,
        file,
      ).toBe(400);
    }
    const draft = await preview(source.sessionId);
    expect(
      (await request("POST", "/gemini/confirm", other.sessionId, { cwd: checkout, id: draft.id }))
        .status,
    ).toBe(409);
    expect(
      (await request("POST", "/gemini/confirm", source.sessionId, { cwd: home, id: draft.id }))
        .status,
    ).toBe(409);
    const launchFrom = (cwd: string, launch: string) =>
      request("POST", "/session", undefined, { cwd, target: { ...target, launch } });
    expect((await launchFrom(checkout, draft.id)).status).toBe(409);
    const first = await confirm(source.sessionId, draft);
    expect((await launchFrom(home, first.launch)).status).toBe(409);
    expect((await launchFrom(checkout, first.launch)).status).toBe(409);
    const second = await confirm(source.sessionId, await preview(source.sessionId));
    await close(source.sessionId);
    expect((await launchFrom(checkout, second.launch)).status).toBe(409);
    await assertNoChild();
  }, 45_000);

  it("expires both unconfirmed previews and unused approvals", async () => {
    let clock = Date.now();
    const now = vi.spyOn(Date, "now").mockImplementation(() => clock);
    try {
      const handoffs = createGeminiHandoffs(() => ({
        checkout,
        source: { cwd: checkout, sessionPath: path.join(home, "source.jsonl") },
      }));
      const first = await handoffs.preview("origin", summary, []);
      clock += 5 * 60_000;
      await expect(handoffs.confirm("origin", first.id, checkout)).rejects.toMatchObject({
        status: 409,
      });
      const second = await handoffs.preview("origin", summary, []);
      const approved = await handoffs.confirm("origin", second.id, checkout);
      clock += 60_000;
      expect(() => handoffs.consume(approved.launch, checkout)).toThrow(/review and confirm/i);
      await assertNoChild();
    } finally {
      now.mockRestore();
    }
  });
});
