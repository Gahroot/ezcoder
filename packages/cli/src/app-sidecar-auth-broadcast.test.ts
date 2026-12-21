import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn, type ChildProcessByStdio } from "node:child_process";
import type { Readable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { bundleFromSource } from "./test-support/source-bundle.js";
import { realpathNative } from "@prestyj/engine/internal/utils/git.js";
import {
  APP_MARKER_CUSTOM_KIND,
  SessionManager,
} from "@prestyj/engine/internal/core/session-manager.js";
import { chatAgentSessionsDir, chatWorkspaceDir } from "./chat-agents/shared.js";

/**
 * Boots the REAL app sidecar daemon and drives it over HTTP, because the bug
 * being covered is cross-session: connecting a provider in one window has to
 * refresh the model picker in every window. A per-session unit test cannot see
 * that — the whole failure lives in which SSE streams receive the frame.
 */
const SIDECAR_SOURCE = path.join(path.dirname(fileURLToPath(import.meta.url)), "app-sidecar.ts");
/** The real sidecar, bundled once from today's source. */
let SIDECAR = "";

beforeAll(async () => {
  SIDECAR = await bundleFromSource(SIDECAR_SOURCE);
}, 60_000);

afterAll(async () => {
  if (SIDECAR) await fs.rm(path.dirname(SIDECAR), { recursive: true, force: true });
});

let tmpHome: string;
let tmpProject: string;
type Daemon = ChildProcessByStdio<null, Readable, Readable>;
let daemon: Daemon | undefined;
let port = 0;
let token = "";
const openStreams: http.IncomingMessage[] = [];
// Removed after the daemon exits: Windows refuses to delete a folder it still has open.
const extraDirs: string[] = [];

/** Start the daemon on an ephemeral port and wait for its listening handshake. */
async function startDaemon(entry = SIDECAR): Promise<void> {
  daemon = spawn(process.execPath, [entry], {
    cwd: tmpProject,
    env: {
      ...process.env,
      HOME: tmpHome,
      USERPROFILE: tmpHome,
      GG_APP_CWD: tmpProject,
      GG_APP_PORT: "0",
      GG_APP_TOKEN: randomUUID(),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  port = await new Promise<number>((resolve, reject) => {
    let out = "";
    const timer = setTimeout(() => reject(new Error(`daemon never listened: ${out}`)), 60_000);
    daemon!.stdout.on("data", (chunk) => {
      out += chunk;
      const match = /GG_APP_LISTENING (\d+) (\S+)/.exec(out);
      if (match) {
        clearTimeout(timer);
        token = match[2];
        resolve(Number(match[1]));
      }
    });
    daemon!.on("error", reject);
    daemon!.on("exit", (code) => reject(new Error(`daemon exited (${code}): ${out}`)));
  });
}

function request(
  method: string,
  urlPath: string,
  opts: { session?: string; body?: unknown; token?: string; host?: string } = {},
): Promise<{ status: number; json: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const payload = opts.body === undefined ? undefined : JSON.stringify(opts.body);
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path: urlPath,
        method,
        headers: {
          ...(payload ? { "content-type": "application/json" } : {}),
          ...(opts.session ? { "x-ez-session": opts.session } : {}),
          // Default to the real token; pass token: "" to exercise the 401 path.
          ...(opts.token !== undefined
            ? opts.token
              ? { "x-ez-token": opts.token }
              : {}
            : { "x-ez-token": token }),
          ...(opts.host ? { host: opts.host } : {}),
        },
      },
      (res) => {
        let raw = "";
        res.on("data", (c) => {
          raw += c;
        });
        res.on("end", () => {
          try {
            resolve({ status: res.statusCode ?? 0, json: raw ? JSON.parse(raw) : {} });
          } catch {
            resolve({ status: res.statusCode ?? 0, json: {} });
          }
        });
      },
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

/** Open a window's SSE stream and collect the events it receives. */
function openEventStream(
  session: string,
): Promise<{ types: string[]; frames: { type: string; data?: Record<string, unknown> }[] }> {
  return new Promise((resolve, reject) => {
    const types: string[] = [];
    const frames: { type: string; data?: Record<string, unknown> }[] = [];
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path: `/events?session=${session}`,
        method: "GET",
        headers: { "x-ez-token": token },
      },
      (res) => {
        openStreams.push(res);
        let buf = "";
        res.on("data", (chunk) => {
          buf += chunk;
          let split = buf.indexOf("\n\n");
          while (split !== -1) {
            const frame = buf.slice(0, split);
            buf = buf.slice(split + 2);
            for (const line of frame.split("\n")) {
              if (!line.startsWith("data: ")) continue;
              try {
                const parsed = JSON.parse(line.slice(6)) as {
                  type: string;
                  data?: Record<string, unknown>;
                };
                types.push(parsed.type);
                frames.push(parsed);
              } catch {
                // Non-JSON keepalives are not events.
              }
            }
            split = buf.indexOf("\n\n");
          }
        });
        resolve({ types, frames });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

async function createSession(mode = "code", cwd = tmpProject): Promise<string> {
  const res = await request("POST", "/session", {
    body: { mode, cwd },
  });
  expect(res.status).toBe(200);
  return res.json.sessionId as string;
}

async function waitFor(predicate: () => boolean, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for condition");
    await new Promise((r) => setTimeout(r, 25));
  }
}

beforeEach(async () => {
  tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), "ez-models-home-"));
  tmpProject = await fs.mkdtemp(path.join(os.tmpdir(), "ez-models-project-"));
  await fs.mkdir(path.join(tmpHome, ".ezcoder"), { recursive: true });
  // No auth.json: the daemon is boot-tolerant when logged out, which is exactly
  // the state a user is in right before they connect their first provider.
  await fs.writeFile(
    path.join(tmpHome, ".ezcoder", "settings.json"),
    JSON.stringify({ autoCompact: false }),
  );
  await startDaemon();
});

afterEach(async ({ task }) => {
  for (const stream of openStreams.splice(0)) stream.destroy();
  const runningDaemon = daemon;
  daemon = undefined;
  if (runningDaemon && runningDaemon.exitCode === null && runningDaemon.signalCode === null) {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 10_000);
      runningDaemon.once("close", () => {
        clearTimeout(timer);
        resolve();
      });
      runningDaemon.kill("SIGKILL");
    });
  }
  // A daemon-side hang (seen once on Windows CI) leaves no trace in the test output.
  if (task.result?.state === "fail") await printSidecarLogTail();
  const removeOptions = { recursive: true, force: true, maxRetries: 10, retryDelay: 100 };
  await fs.rm(tmpHome, removeOptions);
  await fs.rm(tmpProject, removeOptions);
  for (const dir of extraDirs.splice(0)) await fs.rm(dir, removeOptions);
});

async function printSidecarLogTail(): Promise<void> {
  const logFile = path.join(tmpHome, ".ezcoder", "ezcoder-app-sidecar.log");
  const text = await fs.readFile(logFile, "utf-8").catch(() => "(no sidecar log)");
  console.error(`--- ${logFile} (last 200 lines) ---\n${text.split("\n").slice(-200).join("\n")}`);
}

describe("loopback daemon auth", () => {
  it("rejects requests without the per-launch token", async () => {
    const res = await request("POST", "/session", {
      body: { mode: "code", cwd: tmpProject },
      token: "",
    });
    expect(res.status).toBe(401);
  });

  it("rejects requests with a wrong token", async () => {
    const res = await request("GET", "/sessions/background", { token: "not-the-token" });
    expect(res.status).toBe(401);
  });

  it("rejects requests with a non-loopback Host (DNS rebinding)", async () => {
    const res = await request("GET", "/sessions/background", { host: "attacker.example" });
    expect(res.status).toBe(403);
  });
});

describe("a goal window reconnecting", () => {
  it("keeps the goal in the ready frame, as in GET /state", async () => {
    // Live bug: after a daemon restart the app swaps its state for the events
    // stream's "ready" frame, which had no `goal`, so a goal window turned
    // into a plain project screen.
    const goalDir = path.join(tmpHome, ".ezcoder", "goals", "speed");
    await fs.mkdir(goalDir, { recursive: true });
    await fs.writeFile(
      path.join(goalDir, "goal.json"),
      JSON.stringify({
        schemaVersion: 1,
        id: "speed",
        name: "Speed",
        goal: "Make it fast",
        context: [],
        createdAt: "2026-10-11T00:00:00.000Z",
      }),
    );
    const created = await request("POST", "/session", { body: { mode: "code", cwd: goalDir } });
    expect(created.status).toBe(200);
    const session = created.json.sessionId as string;
    // The app also keeps the conversation file, to reopen it after a restart.
    expect(typeof created.json.sessionPath).toBe("string");

    const stream = await openEventStream(session);
    await waitFor(() => stream.types.includes("ready"));
    const ready = stream.frames.find((frame) => frame.type === "ready");
    expect(ready?.data?.goal).toMatchObject({ id: "speed", name: "Speed" });
    // And the questions it can still answer, so stale cards from a dead run close.
    expect(ready?.data?.openAsks).toEqual([]);
    const state = await request("GET", "/state", { session });
    expect(state.json.goal).toMatchObject({ id: "speed", name: "Speed" });
  });

  it("shows the attached project's uncommitted files, not the goal folder's", async () => {
    // Live bug: the goal window read git from its own folder under
    // ~/.ezcoder/goals, so the titlebar never showed what the agent had changed.
    const project = path.join(tmpHome, "site");
    await fs.mkdir(project, { recursive: true });
    execFileSync("git", ["init", "-q"], { cwd: project });
    await fs.writeFile(path.join(project, "a.txt"), "changed by the agent\n");
    await fs.writeFile(path.join(project, "b.txt"), "and this\n");
    const goalDir = path.join(tmpHome, ".ezcoder", "goals", "site-speed");
    await fs.mkdir(goalDir, { recursive: true });
    await fs.writeFile(
      path.join(goalDir, "goal.json"),
      JSON.stringify({
        schemaVersion: 1,
        id: "site-speed",
        name: "Site speed",
        goal: "Make it fast",
        context: [{ path: project, kind: "folder" }],
        createdAt: "2026-10-11T00:00:00.000Z",
      }),
    );
    const created = await request("POST", "/session", { body: { mode: "code", cwd: goalDir } });
    expect(created.status).toBe(200);
    // A busy machine can make the first git read miss its 2 s limit; the
    // sidecar then re-reads in the background, so poll briefly for the result.
    const sessionId = created.json.sessionId as string;
    let state = await request("GET", "/state", { session: sessionId });
    for (let i = 0; i < 40 && state.json.isGitRepo !== true; i++) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      state = await request("GET", "/state", { session: sessionId });
    }
    expect(state.json.isGitRepo).toBe(true);
    expect(state.json.gitDirtyFileCount).toBe(2);
  });
});

describe("two windows on one checkout", () => {
  it("both follow a branch switch made outside the app", async () => {
    // Live bug: windows on the same folder share one checkout, and a switch in
    // one left the other showing (and its agent assuming) the old branch until
    // its own next run ended.
    const repo = path.join(tmpHome, "shared");
    await fs.mkdir(repo, { recursive: true });
    const g = (...args: string[]) =>
      execFileSync(
        "git",
        [
          "-c",
          "user.name=T",
          "-c",
          "user.email=t@example.com",
          "-c",
          "commit.gpgsign=false",
          ...args,
        ],
        { cwd: repo, stdio: "ignore" },
      );
    g("init", "-q", "-b", "main");
    await fs.writeFile(path.join(repo, "a.txt"), "a\n");
    g("add", "-A");
    g("commit", "-q", "-m", "init");
    const a = await request("POST", "/session", { body: { mode: "code", cwd: repo } });
    const b = await request("POST", "/session", { body: { mode: "code", cwd: repo } });
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    const branchOf = async (session: string) =>
      (await request("GET", "/state", { session })).json.gitBranch as string | null;
    const waitFor = async (session: string, branch: string) => {
      for (let i = 0; i < 60; i++) {
        if ((await branchOf(session)) === branch) return branch;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      return branchOf(session);
    };
    expect(await waitFor(b.json.sessionId as string, "main")).toBe("main");

    g("switch", "-q", "-c", "feature");

    expect(await waitFor(a.json.sessionId as string, "feature")).toBe("feature");
    expect(await waitFor(b.json.sessionId as string, "feature")).toBe("feature");
  }, 30_000);

  it("reopens a conversation in its folder, making no worktree, once the folder moved on", async () => {
    const running = daemon;
    daemon = undefined;
    await new Promise<void>((resolve) => {
      running?.once("close", () => resolve());
      running?.kill("SIGKILL");
    });
    await fs.writeFile(
      path.join(tmpHome, ".ezcoder", "auth.json"),
      JSON.stringify({
        anthropic: {
          accessToken: "fake",
          refreshToken: "fake",
          expiresAt: Date.now() + 86_400_000,
        },
      }),
    );
    await startDaemon();
    const repo = path.join(tmpHome, "keep");
    await fs.mkdir(repo, { recursive: true });
    const g = (...args: string[]) =>
      execFileSync(
        "git",
        [
          "-c",
          "user.name=T",
          "-c",
          "user.email=t@example.com",
          "-c",
          "commit.gpgsign=false",
          ...args,
        ],
        { cwd: repo, encoding: "utf8" },
      );
    g("init", "-q", "-b", "develop");
    await fs.writeFile(path.join(repo, "a.txt"), "a\n");
    g("add", "-A");
    g("commit", "-q", "-m", "init");

    // One window, alone on the folder: the pick switches it in place.
    const a = await request("POST", "/session", { body: { mode: "code", cwd: repo } });
    const conversation = a.json.sessionPath;
    expect(typeof conversation).toBe("string");
    const picked = await request("POST", "/git/branch", {
      session: a.json.sessionId as string,
      body: { branch: "feature/y", create: true },
    });
    expect(picked.json).toMatchObject({ kind: "switched", branch: "feature/y" });
    await request("DELETE", `/session/${a.json.sessionId as string}`);

    // Later the folder is back on develop (a terminal, another project window).
    g("switch", "-q", "develop");

    const resumed = await request("POST", "/session", {
      body: { mode: "code", cwd: repo, sessionPath: conversation },
    });
    expect(resumed.json.error ?? null).toBeNull();
    // Reopening never runs git hooks or a setup install unasked: no worktree.
    expect(resumed.json.cwd).toBe(repo);
    const state = await request("GET", "/state", { session: resumed.json.sessionId as string });
    expect(state.json.gitBranch).toBe("develop");
    expect(g("worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(1);
    expect(existsSync(path.join(tmpHome, ".ezcoder", "worktrees"))).toBe(false);
    // The chat says why, and where to pick the branch, and keeps saying it on restore.
    const history = await request("GET", "/history", { session: resumed.json.sessionId as string });
    expect(JSON.stringify(history.json)).toContain(
      "This conversation was on branch feature/y, but the project folder is on develop now. " +
        "To continue on feature/y, pick it in the Git panel's Branches tab.",
    );
  }, 40_000);

  it("moves only the picking window onto a new branch, in its own worktree", async () => {
    // A branch picked in one window must not move the others on the same folder.
    // Resuming a conversation needs a login, as it does for every real user.
    const running = daemon;
    daemon = undefined;
    await new Promise<void>((resolve) => {
      running?.once("close", () => resolve());
      running?.kill("SIGKILL");
    });
    await fs.writeFile(
      path.join(tmpHome, ".ezcoder", "auth.json"),
      JSON.stringify({
        anthropic: {
          accessToken: "fake",
          refreshToken: "fake",
          expiresAt: Date.now() + 86_400_000,
        },
      }),
    );
    await startDaemon();
    const repo = path.join(tmpHome, "picker");
    await fs.mkdir(repo, { recursive: true });
    const g = (...args: string[]) =>
      execFileSync(
        "git",
        [
          "-c",
          "user.name=T",
          "-c",
          "user.email=t@example.com",
          "-c",
          "commit.gpgsign=false",
          ...args,
        ],
        { cwd: repo, encoding: "utf8" },
      );
    g("init", "-q", "-b", "develop");
    await fs.writeFile(path.join(repo, ".gitignore"), ".env\n");
    await fs.writeFile(path.join(repo, ".env"), "TOKEN=x\n");
    await fs.writeFile(path.join(repo, "a.txt"), "a\n");
    g("add", "-A");
    g("commit", "-q", "-m", "init");
    const a = await request("POST", "/session", { body: { mode: "code", cwd: repo } });
    const b = await request("POST", "/session", { body: { mode: "code", cwd: repo } });
    const sessionA = a.json.sessionId as string;

    const listed = await request("GET", "/git/branches", { session: sessionA });
    expect(listed.status).toBe(200);
    expect(listed.json.current).toBe("develop");
    expect(listed.json.sharedWith).toBe("1 other open EZ Coder window");

    const picked = await request("POST", "/git/branch", {
      session: sessionA,
      body: { branch: "feature/x", create: true },
    });
    expect(picked.status).toBe(200);
    expect(picked.json.kind).toBe("moved");
    const tree = picked.json.path as string;
    expect(tree.startsWith(await realpathNative(path.join(tmpHome, ".ezcoder", "worktrees")))).toBe(
      true,
    );
    // The shared folder (and window B on it) stays on its branch.
    expect(g("branch", "--show-current").trim()).toBe("develop");
    expect(
      (await request("GET", "/state", { session: b.json.sessionId as string })).json.gitBranch,
    ).toBe("develop");
    expect(await fs.readFile(path.join(tree, ".env"), "utf8")).toBe("TOKEN=x\n");

    // Home lists the worktree under the project; its folder is a EZ one.
    const trees = await request("GET", `/git/worktrees?cwd=${encodeURIComponent(repo)}`, {
      session: sessionA,
    });
    expect(trees.json.worktrees).toEqual([
      expect.objectContaining({ path: tree, branch: "feature/x", managed: true, dirty: 0 }),
    ]);

    // Window A re-opens in the worktree, on the new branch.
    const moved = await request("POST", "/session", {
      body: { mode: "code", cwd: tree, sessionPath: picked.json.sessionPath ?? undefined },
    });
    expect(moved.json.error ?? null).toBeNull();
    const state = await request("GET", "/state", { session: moved.json.sessionId as string });
    expect(state.json.gitBranch).toBe("feature/x");
    // Home opens on the project, not the worktree folder.
    expect(state.json.worktreeOf).toBe(await realpathNative(repo));

    // It can't be removed while a window is open in it; after closing, it can.
    const blocked = await request("POST", "/git/worktrees/remove", {
      session: b.json.sessionId as string,
      body: { cwd: repo, path: tree },
    });
    expect(blocked.status).toBe(409);
    await request("DELETE", `/session/${moved.json.sessionId as string}`);
    const removed = await request("POST", "/git/worktrees/remove", {
      session: b.json.sessionId as string,
      body: { cwd: repo, path: tree },
    });
    expect(removed.json).toEqual({ ok: true });
    expect(existsSync(tree)).toBe(false);
    expect(g("branch", "--list", "feature/x").trim()).toBe("feature/x");

    // "Switch here" moves the shared folder for everyone, on request only.
    const here = await request("POST", "/git/branch", {
      session: b.json.sessionId as string,
      body: { branch: "feature/x", create: false, placement: "here" },
    });
    expect(here.json).toMatchObject({ kind: "switched", branch: "feature/x" });
    expect(g("branch", "--show-current").trim()).toBe("feature/x");
  }, 40_000);
});

describe("returning to Chat from Code", () => {
  // Anthropic is OAuth-only in EZ Coder, so seed a signed-in account.
  beforeEach(async () => {
    await fs.writeFile(
      path.join(tmpHome, ".ezcoder", "auth.json"),
      JSON.stringify({
        anthropic: {
          accessToken: "fake-access",
          refreshToken: "fake-refresh",
          expiresAt: Date.now() + 86_400_000,
        },
      }),
    );
    await createSession();
  });

  it("restores a specialist without a handoff when the client omits the agent", async () => {
    const cwd = chatWorkspaceDir(tmpProject);
    const root = chatAgentSessionsDir(path.join(tmpHome, ".ezcoder", "sessions"), "research");
    const saved = await new SessionManager(root).create(cwd, "anthropic", "claude-sonnet-5");
    const opened = await request("POST", "/session", {
      body: { mode: "chat", cwd, sessionPath: saved.path },
    });
    expect(opened.status).toBe(200);
    expect(opened.json.sessionPath).toBe(saved.path);
    const session = opened.json.sessionId as string;
    expect((await request("GET", "/state", { session })).json.chatAgent).toBe("research");
  });

  it("reopens General's transcript with the agent it was handed to", async () => {
    const cwd = chatWorkspaceDir(tmpProject);
    const root = chatAgentSessionsDir(path.join(tmpHome, ".ezcoder", "sessions"), "general");
    const timestamp = new Date().toISOString();
    const saved = await new SessionManager(root).create(cwd, "anthropic", "claude-sonnet-5", {
      initialEntries: [
        {
          type: "message",
          id: "m1",
          parentId: null,
          timestamp,
          message: { role: "user", content: "Remember my morning walk" },
        },
        {
          type: "custom",
          id: "handoff",
          parentId: null,
          timestamp,
          kind: APP_MARKER_CUSTOM_KIND,
          data: {
            version: 1,
            kind: "agent_handoff",
            afterMessageCount: 1,
            data: { chatAgent: "therapist" },
          },
        },
      ],
    });

    // The sidebar names the folder's agent; the rail remembers the active one.
    for (const chatAgent of ["general", "therapist"]) {
      const opened = await request("POST", "/session", {
        body: { mode: "chat", cwd, sessionPath: saved.path, chatAgent },
      });
      expect(opened.status).toBe(200);
      expect(opened.json.sessionPath).toBe(saved.path);
      const session = opened.json.sessionId as string;
      expect((await request("GET", "/state", { session })).json.chatAgent).toBe("therapist");
      const history = await request("GET", "/history", { session });
      expect(history.json.history).toContainEqual(
        expect.objectContaining({ role: "user", text: "Remember my morning walk" }),
      );
      await request("DELETE", `/session/${session}?detach=1`);
    }
  });
});

describe("a window whose saved conversation is gone", () => {
  it("opens a fresh session instead of failing", async () => {
    // Live bug: after a restart the app asked to resume a deleted session
    // file; the create failed and the window had no session, so even its
    // goal list said "Couldn't load your goals".
    const gone = path.join(
      tmpHome,
      ".ezcoder",
      "sessions",
      "deleted",
      "2026-10-11T00-00-00_gone.jsonl",
    );
    const created = await request("POST", "/session", {
      body: { mode: "code", cwd: tmpProject, sessionPath: gone },
    });
    expect(created.status).toBe(200);
    expect(typeof created.json.sessionId).toBe("string");
    expect(created.json.sessionPath).not.toBe(gone);
  });
});

describe("model choices in one Code project", () => {
  // EZ: kimi-for-coding runs on the Moonshot key (no separate Kimi Code plan key),
  // so the saved conversation keeps its own model instead of the default.
  it("reopens a saved conversation on its own model, not the default", async () => {
    const root = path.join(tmpHome, ".ezcoder", "sessions");
    const saved = await new SessionManager(root).create(tmpProject, "moonshot", "kimi-for-coding");
    await fs.writeFile(
      path.join(tmpHome, ".ezcoder", "auth.json"),
      JSON.stringify({
        moonshot: { accessToken: "test", refreshToken: "", expiresAt: Date.now() + 3_600_000 },
      }),
    );
    await fs.writeFile(
      path.join(tmpHome, ".ezcoder", "settings.json"),
      JSON.stringify({ defaultProvider: "moonshot", defaultModel: "kimi-k2.7-code" }),
    );
    const opened = await request("POST", "/session", {
      body: { mode: "code", cwd: tmpProject, sessionPath: saved.path },
    });
    expect(opened.status).toBe(200);
    expect(opened.json.sessionPath).toBe(saved.path);
    const session = opened.json.sessionId as string;
    expect((await request("GET", "/state", { session })).json.model).toBe("kimi-for-coding");
  });

  it("inherits the last pick only at creation, then restores each session independently", async () => {
    // EZ: Anthropic connects by sign-in only, so seed the stored sign-in directly.
    await fs.writeFile(
      path.join(tmpHome, ".ezcoder", "auth.json"),
      JSON.stringify({
        anthropic: { accessToken: "test", refreshToken: "", expiresAt: Date.now() + 3_600_000 },
      }),
    );
    await fs.writeFile(
      path.join(tmpHome, ".ezcoder", "settings.json"),
      JSON.stringify({
        autoCompact: false,
        defaultProvider: "anthropic",
        defaultModel: "claude-opus-5-6",
        thinkingEnabled: true,
        thinkingLevel: "low",
      }),
    );
    const open = async (sessionPath?: string) => {
      const res = await request("POST", "/session", {
        body: { mode: "code", cwd: tmpProject, sessionPath },
      });
      expect(res.status).toBe(200);
      const session = res.json.sessionId as string;
      const state = async () => (await request("GET", "/state", { session })).json;
      const pick = async (model: string, level: string | null) => {
        expect((await request("POST", "/model", { session, body: { model } })).status).toBe(200);
        await think(level);
      };
      const think = async (level: string | null) => {
        expect((await request("POST", "/thinking", { session, body: { level } })).status).toBe(200);
      };
      expect(typeof res.json.sessionPath).toBe("string");
      return { path: res.json.sessionPath as string, state, pick, think };
    };
    const a = await open();
    const catalog = await request("GET", "/models", { session: await createSession() });
    for (const id of ["claude-opus-5-6", "claude-sonnet-5-6"]) {
      expect(catalog.json.models).toContainEqual(
        expect.objectContaining({ id, requiresThinking: true }),
      );
    }
    const starting = { model: "claude-opus-5-6", thinkingLevel: "low" };
    expect(await a.state()).toMatchObject(starting);
    const first = { model: "claude-sonnet-5-6", thinkingLevel: "high" };
    await a.pick(first.model, first.thinkingLevel);
    const b = await open();
    expect(await b.state()).toMatchObject(first);
    const second = { model: "claude-haiku-5-5", thinkingLevel: null };
    await b.pick(second.model, second.thinkingLevel);
    expect(await a.state()).toMatchObject(first);
    await a.think("medium");
    const c = await open();
    expect(await c.state()).toMatchObject(second);

    const running = daemon!;
    await new Promise<void>((resolve) => {
      running.once("close", () => resolve());
      running.kill("SIGKILL");
    });
    await startDaemon();
    const reopened = await open(a.path);
    expect(await reopened.state()).toMatchObject({ ...first, thinkingLevel: "medium" });
    await reopened.pick(starting.model, starting.thinkingLevel);
    const bAgain = await open(b.path);
    expect(await bAgain.state()).toMatchObject(second);
    // No explicit pick in C: the model it inherited is still its own after a restart.
    const cAgain = await open(c.path);
    expect(await cAgain.state()).toMatchObject(second);
    const fresh = await open();
    expect(await fresh.state()).toMatchObject(starting);
  }, 60_000);
});

describe("Claude Opus 5.6 and Sonnet 5.6", () => {
  it("lists both, keeps each pick per session across a restart and leaves 5.5 choices alone", async () => {
    await fs.writeFile(
      path.join(tmpHome, ".ezcoder", "auth.json"),
      JSON.stringify({
        anthropic: { accessToken: "test", refreshToken: "", expiresAt: Date.now() + 3_600_000 },
      }),
    );
    await fs.writeFile(
      path.join(tmpHome, ".ezcoder", "settings.json"),
      JSON.stringify({
        autoCompact: false,
        defaultProvider: "anthropic",
        defaultModel: "claude-sonnet-5-5",
        thinkingEnabled: true,
        thinkingLevel: "high",
      }),
    );
    const root = path.join(tmpHome, ".ezcoder", "sessions");
    const older = await new SessionManager(root).create(tmpProject, "anthropic", "claude-opus-5-5");
    const open = async (sessionPath?: string) => {
      const res = await request("POST", "/session", {
        body: { mode: "code", cwd: tmpProject, sessionPath },
      });
      expect(res.status).toBe(200);
      const session = res.json.sessionId as string;
      return {
        session,
        path: res.json.sessionPath as string,
        state: async () => (await request("GET", "/state", { session })).json,
        pick: async (model: string, level: string) => {
          expect((await request("POST", "/model", { session, body: { model } })).status).toBe(200);
          expect((await request("POST", "/thinking", { session, body: { level } })).status).toBe(
            200,
          );
        },
      };
    };

    const a = await open();
    const models = (await request("GET", "/models", { session: a.session })).json.models as {
      id: string;
      name: string;
      provider: string;
      unavailable?: string;
    }[];
    for (const [id, name] of [
      ["claude-opus-5-6", "Claude Opus 5.6"],
      ["claude-sonnet-5-6", "Claude Sonnet 5.6"],
      ["claude-opus-5-5", "Claude Opus 5.5"],
      ["claude-sonnet-5-5", "Claude Sonnet 5.5"],
    ]) {
      expect(models.find((m) => m.id === id)).toMatchObject({ name, provider: "anthropic" });
      expect(models.find((m) => m.id === id)?.unavailable).toBeUndefined();
    }
    // A new session starts on the saved default, not on a newer model.
    expect(await a.state()).toMatchObject({ model: "claude-sonnet-5-5", thinkingLevel: "high" });

    await a.pick("claude-opus-5-6", "xhigh");
    const b = await open();
    await b.pick("claude-sonnet-5-6", "max");
    expect(await a.state()).toMatchObject({ model: "claude-opus-5-6", thinkingLevel: "xhigh" });

    const running = daemon!;
    await new Promise<void>((resolve) => {
      running.once("close", () => resolve());
      running.kill("SIGKILL");
    });
    await startDaemon();
    expect(await (await open(a.path)).state()).toMatchObject({
      provider: "anthropic",
      model: "claude-opus-5-6",
      thinkingLevel: "xhigh",
    });
    expect(await (await open(b.path)).state()).toMatchObject({
      provider: "anthropic",
      model: "claude-sonnet-5-6",
      thinkingLevel: "max",
    });
    // A conversation saved on Opus 5.5 is never moved to 5.6.
    expect((await (await open(older.path)).state()).model).toBe("claude-opus-5-5");
    const saved = JSON.parse(
      await fs.readFile(path.join(tmpHome, ".ezcoder", "settings.json"), "utf8"),
    ) as Record<string, unknown>;
    expect(saved.defaultModel).toBe("claude-sonnet-5-6");
  }, 90_000);
});

describe("running Claude 5.6 against an offline Messages API", () => {
  /** A local stand-in for the Messages API that records every request it gets. */
  async function stubAnthropic() {
    const seen: { url: string; auth: string; body: Record<string, unknown> }[] = [];
    const server = http.createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
        seen.push({ url: req.url ?? "", auth: String(req.headers.authorization ?? ""), body });
        if (!req.url?.startsWith("/v1/messages") || req.url.includes("count_tokens")) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ input_tokens: 10 }));
          return;
        }
        const ev = (e: Record<string, unknown>) =>
          `event: ${String(e.type)}\ndata: ${JSON.stringify(e)}\n\n`;
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end(
          [
            {
              type: "message_start",
              message: {
                id: "msg_stub",
                type: "message",
                role: "assistant",
                model: body.model,
                content: [],
                stop_reason: null,
                usage: { input_tokens: 10, output_tokens: 1 },
              },
            },
            { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
            {
              type: "content_block_delta",
              index: 0,
              delta: { type: "text_delta", text: `stub reply from ${String(body.model)}` },
            },
            { type: "content_block_stop", index: 0 },
            {
              type: "message_delta",
              delta: { stop_reason: "end_turn" },
              usage: { output_tokens: 5 },
            },
            { type: "message_stop" },
          ]
            .map(ev)
            .join(""),
        );
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    // A throwaway API key in this test's temp HOME, pointed at the stub.
    await fs.writeFile(
      path.join(tmpHome, ".ezcoder", "auth.json"),
      JSON.stringify({
        anthropic: {
          accessToken: "sk-ant-api-offline-stub",
          refreshToken: "",
          expiresAt: Date.now() + 3_600_000,
          baseUrl: url,
        },
      }),
    );
    const turns = () =>
      seen.filter((r) => r.url.startsWith("/v1/messages?") || r.url === "/v1/messages");
    return { server, turns };
  }

  it("sends each picked 5.6 model with its effort from an app session", async () => {
    const { server, turns } = await stubAnthropic();
    try {
      for (const [model, level] of [
        ["claude-opus-5-6", "xhigh"],
        ["claude-sonnet-5-6", "max"],
      ] as const) {
        const session = await createSession();
        const events = await openEventStream(session);
        expect((await request("POST", "/model", { session, body: { model } })).status).toBe(200);
        expect((await request("POST", "/thinking", { session, body: { level } })).status).toBe(200);
        const before = turns().length;
        expect(
          (await request("POST", "/prompt", { session, body: { text: "Say hi." } })).status,
        ).toBe(202);
        await waitFor(() => events.types.includes("run_end"), 60_000);
        expect(events.frames.find((f) => f.type === "run_end")?.data?.failed).not.toBe(true);
        const sent = turns().slice(before);
        expect(sent.length).toBeGreaterThan(0);
        for (const turn of sent) {
          expect(turn.body.model).toBe(model);
          expect(turn.body.thinking).toMatchObject({ type: "adaptive" });
          expect(turn.body.output_config).toMatchObject({ effort: level });
          expect(turn.body.temperature).toBeUndefined();
          expect(JSON.stringify(turn.body)).not.toContain("budget_tokens");
          expect(["auto", undefined]).toContain(
            (turn.body.tool_choice as { type?: string } | undefined)?.type,
          );
        }
        const history = await request("GET", "/history", { session });
        expect(JSON.stringify(history.json.history)).toContain(`stub reply from ${model}`);
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 120_000);

  it("lists and runs both 5.6 models in a Play channel", async () => {
    const { server, turns } = await stubAnthropic();
    try {
      const home = await createSession();
      const made = await request("POST", "/play/channels", {
        session: home,
        body: { name: "Crew" },
      });
      expect(made.status).toBe(200);
      const channelId = (made.json.channel as { id: string }).id;
      const channelDir = path.join(tmpHome, ".ezcoder", "play", "channels", channelId);
      for (const [model, level] of [
        ["claude-sonnet-5-6", "medium"],
        ["claude-opus-5-6", "max"],
      ] as const) {
        const session = await createSession("code", channelDir);
        const models = (await request("GET", "/models", { session })).json.models as {
          id: string;
          unavailable?: string;
        }[];
        expect(models.find((m) => m.id === model)).toBeDefined();
        expect(models.find((m) => m.id === model)?.unavailable).toBeUndefined();
        const events = await openEventStream(session);
        expect((await request("POST", "/model", { session, body: { model } })).status).toBe(200);
        expect((await request("POST", "/thinking", { session, body: { level } })).status).toBe(200);
        const before = turns().length;
        expect(
          (await request("POST", "/prompt", { session, body: { text: "Status?" } })).status,
        ).toBe(202);
        await waitFor(() => events.types.includes("run_end"), 60_000);
        const sent = turns().slice(before);
        expect(sent.length).toBeGreaterThan(0);
        for (const turn of sent) {
          expect(turn.body.model).toBe(model);
          expect(turn.body.output_config).toMatchObject({ effort: level });
        }
        expect((await request("GET", "/state", { session })).json.model).toBe(model);
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 120_000);

  it("sends each 5.6 model from the headless CLI", async () => {
    const { server, turns } = await stubAnthropic();
    const cli = await bundleFromSource(
      path.join(path.dirname(fileURLToPath(import.meta.url)), "cli.ts"),
    );
    extraDirs.push(path.dirname(cli));
    // The bundle keeps import.meta.url on cli.ts, so its own entry guard never fires.
    const entry = path.join(path.dirname(cli), "run-cli.mjs");
    await fs.writeFile(
      entry,
      `const m = await import(${JSON.stringify(pathToFileURL(cli).href)});\nawait m.main();\n`,
    );
    try {
      for (const [model, level] of [
        ["claude-opus-5-6", "high"],
        ["claude-sonnet-5-6", "low"],
      ] as const) {
        const before = turns().length;
        // Async: the stub server shares this process, so a blocking spawn would starve it.
        const run = await new Promise<{ status: number | null; stdout: string; stderr: string }>(
          (resolve, reject) => {
            const child = spawn(
              process.execPath,
              [
                entry,
                "--json",
                "--provider",
                "anthropic",
                "--model",
                model,
                "--thinking",
                level,
                "Say hi.",
              ],
              {
                cwd: tmpProject,
                env: { ...process.env, HOME: tmpHome, USERPROFILE: tmpHome },
                stdio: ["ignore", "pipe", "pipe"],
              },
            );
            let stdout = "";
            let stderr = "";
            child.stdout.on("data", (c) => (stdout += c));
            child.stderr.on("data", (c) => (stderr += c));
            const timer = setTimeout(() => child.kill("SIGKILL"), 60_000);
            child.on("error", reject);
            child.on("close", (status) => {
              clearTimeout(timer);
              resolve({ status, stdout, stderr });
            });
          },
        );
        expect(run.status, run.stderr.slice(-800)).toBe(0);
        expect(run.stdout).toContain(`stub reply from ${model}`);
        const sent = turns().slice(before);
        expect(sent.length).toBeGreaterThan(0);
        for (const turn of sent) {
          expect(turn.body.model).toBe(model);
          expect(turn.body.output_config).toMatchObject({ effort: level });
        }
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 180_000);
});

describe("a model that spends real money", () => {
  /** Restart the daemon logged in to Anthropic, with fast mode saved as the default. */
  async function restartWithSavedPaidModel(): Promise<void> {
    const running = daemon;
    daemon = undefined;
    if (running && running.exitCode === null && running.signalCode === null) {
      await new Promise<void>((resolve) => {
        running.once("close", () => resolve());
        running.kill("SIGKILL");
      });
    }
    await fs.writeFile(
      path.join(tmpHome, ".ezcoder", "auth.json"),
      JSON.stringify({
        anthropic: {
          accessToken: "sk-ant-oat-fake-for-tests",
          refreshToken: "fake-refresh",
          expiresAt: Date.now() + 86_400_000,
        },
      }),
    );
    await fs.writeFile(
      path.join(tmpHome, ".ezcoder", "settings.json"),
      JSON.stringify({
        autoCompact: false,
        defaultProvider: "anthropic",
        defaultModel: "claude-fable-5-2-fast",
      }),
    );
    await startDaemon();
  }

  it("never restores, follows into, or switches to it without explicit confirmation", async () => {
    await restartWithSavedPaidModel();
    const session = await createSession();

    // A saved paid default boots the standard model instead.
    const boot = await request("GET", "/state", { session });
    expect(boot.json.model).toBe("claude-fable-5-2");

    // Switching without the user's confirmation is refused, and nothing changes.
    const refused = await request("POST", "/model", {
      session,
      body: { model: "claude-fable-5-2-fast" },
    });
    expect(refused.status).toBe(409);
    expect(refused.json.requiresPaidConfirmation).toBe(true);
    expect((await request("GET", "/state", { session })).json.model).toBe("claude-fable-5-2");

    // With confirmation it switches, but only this session: Nolan stays on the
    // standard model and the saved default is never the paid tier.
    const confirmed = await request("POST", "/model", {
      session,
      body: { model: "claude-fable-5-2-fast", confirmPaid: true },
    });
    expect(confirmed.status).toBe(200);
    const after = await request("GET", "/state", { session });
    expect(after.json.model).toBe("claude-fable-5-2-fast");
    expect(after.json.nolanModel).toBe("claude-fable-5-2");
    const saved = JSON.parse(
      await fs.readFile(path.join(tmpHome, ".ezcoder", "settings.json"), "utf-8"),
    ) as { defaultModel?: string };
    expect(saved.defaultModel).toBe("claude-fable-5-2");

    // Nolan can't be pinned to it either.
    const nolanPin = await request("POST", "/nolan/model", {
      session,
      body: { model: "claude-fable-5-2-fast" },
    });
    expect(nolanPin.status).toBe(400);
    await request("DELETE", `/session/${session}`);
    const resumed = await request("POST", "/session", {
      body: { mode: "code", cwd: tmpProject, sessionPath: after.json.sessionPath },
    });
    expect(resumed.json.sessionPath).toBe(after.json.sessionPath);
    const state = await request("GET", "/state", { session: resumed.json.sessionId as string });
    expect(state.json.model).toBe("claude-fable-5-2");
  }, 120_000);
});

describe("connecting a provider", () => {
  it("refreshes models in every window, not just the one that connected", async () => {
    const windowA = await createSession();
    const windowB = await createSession();
    const streamA = await openEventStream(windowA);
    const streamB = await openEventStream(windowB);

    // Logged out: no cloud provider's models are offered yet. Local providers
    // (Ollama, LM Studio) need no auth and may already be running on this
    // machine, so exclude them — the assertion is about auth-gated models only.
    const before = await request("GET", "/models", { session: windowA });
    const beforeCloud = (before.json.models as { local?: boolean }[]).filter((m) => !m.local);
    expect(beforeCloud).toEqual([]);

    // Connect a provider from window A only.
    const connect = await request("POST", "/auth/apikey", {
      session: windowA,
      body: { provider: "xai", key: "sk-test-key" },
    });
    expect(connect.status).toBe(200);

    // Both windows must be told, because ~/.ezcoder/auth.json is shared. Without the
    // fan-out, window B's picker stayed stale until the session was reopened.
    await waitFor(() => streamA.types.includes("models_change"));
    await waitFor(() => streamB.types.includes("models_change"));

    // And the refetch each window now performs actually returns the new models.
    const after = await request("GET", "/models", { session: windowB });
    const cloudModels = (after.json.models as { provider: string; local?: boolean }[]).filter(
      (m) => !m.local,
    );
    expect(cloudModels.length).toBeGreaterThan(0);
    expect(cloudModels.every((m) => m.provider === "xai")).toBe(true);
  }, 90_000);

  it("closes the login modal in every window via auth_done", async () => {
    const windowA = await createSession();
    const windowB = await createSession();
    const streamA = await openEventStream(windowA);
    const streamB = await openEventStream(windowB);

    await request("POST", "/auth/apikey", {
      session: windowA,
      body: { provider: "xai", key: "sk-test-key" },
    });

    // auth_done closes the modal; auth_change refreshes the connection dots.
    // A second window sitting on the login screen needs both.
    await waitFor(() => streamA.types.includes("auth_done"));
    await waitFor(() => streamB.types.includes("auth_done"));
    await waitFor(() => streamA.types.includes("auth_change"));
    await waitFor(() => streamB.types.includes("auth_change"));
  }, 90_000);
});

describe("OAuth login across windows", () => {
  /** Park an Anthropic OAuth flow at its "paste the code" step in one window. */
  async function startParkedLogin(session: string): Promise<{ types: string[] }> {
    const stream = await openEventStream(session);
    const started = await request("POST", "/auth/oauth/start", {
      session,
      body: { provider: "anthropic", attemptId: "attempt-anthropic-1" },
    });
    expect(started.status).toBe(202);
    // The flow opens a browser URL, then blocks on the pasted code.
    await waitFor(() => stream.types.includes("auth_need_code"));
    return stream;
  }

  it("keeps login progress in the window that started it", async () => {
    const windowA = await createSession();
    const windowB = await createSession();
    const streamB = await openEventStream(windowB);
    const streamA = await startParkedLogin(windowA);

    expect(streamA.types).toContain("auth_url");
    expect(streamA.types).toContain("auth_need_code");
    // Window B never pressed Connect — opening its browser or prompting it for
    // a code it does not have would be nonsense. Progress stays scoped.
    expect(streamB.types).not.toContain("auth_url");
    expect(streamB.types).not.toContain("auth_need_code");
  }, 90_000);

  it("refuses a second window's login for the same provider", async () => {
    const windowA = await createSession();
    const windowB = await createSession();
    await startParkedLogin(windowA);

    // Two flows for one provider means two browser tabs and two token
    // exchanges racing to write the same auth.json entry. The per-session
    // guard cannot see across windows; the daemon-wide one must.
    const second = await request("POST", "/auth/oauth/start", {
      session: windowB,
      body: { provider: "anthropic", attemptId: "attempt-anthropic-2" },
    });
    expect(second.status).toBe(409);
    expect(String(second.json.error)).toContain("another window");
  }, 90_000);

  it("allows a different provider to log in concurrently", async () => {
    const windowA = await createSession();
    const windowB = await createSession();
    await startParkedLogin(windowA);

    // The guard is per provider, not a global lock: connecting Anthropic in
    // one window must not block connecting OpenAI in another.
    const other = await request("POST", "/auth/oauth/start", {
      session: windowB,
      body: { provider: "openai", attemptId: "attempt-openai-1" },
    });
    expect(other.status).toBe(202);
  }, 90_000);

  it("reports a failed login only to the window that attempted it", async () => {
    const windowA = await createSession();
    const windowB = await createSession();
    const streamB = await openEventStream(windowB);
    const streamA = await startParkedLogin(windowA);

    // A malformed code fails the state check locally — no network needed.
    const sent = await request("POST", "/auth/oauth/code", {
      session: windowA,
      body: { code: "bogus#mismatch", attemptId: "attempt-anthropic-1" },
    });
    expect(sent.status).toBe(200);
    await waitFor(() => streamA.types.includes("auth_error"));

    // Window B attempted nothing, so it has no failure to report. Its modal
    // correctly still offers to connect.
    expect(streamB.types).not.toContain("auth_error");
  }, 90_000);

  it("frees the provider again after a failed login", async () => {
    const windowA = await createSession();
    const windowB = await createSession();
    const streamA = await startParkedLogin(windowA);

    await request("POST", "/auth/oauth/code", {
      session: windowA,
      body: { code: "bogus#mismatch", attemptId: "attempt-anthropic-1" },
    });
    await waitFor(() => streamA.types.includes("auth_error"));

    // A failed attempt must release the daemon-wide guard, or the provider
    // would be permanently unloggable until the app restarts.
    const retry = await request("POST", "/auth/oauth/start", {
      session: windowB,
      body: { provider: "anthropic", attemptId: "attempt-anthropic-3" },
    });
    expect(retry.status).toBe(202);
  }, 90_000);
});

async function providerStatus(session: string, value: string): Promise<Record<string, unknown>> {
  const res = await request("GET", "/auth/status", { session });
  expect(res.status).toBe(200);
  const providers = res.json.providers as Record<string, unknown>[];
  const found = providers.find((p) => p.value === value);
  expect(found).toBeDefined();
  return found!;
}

/**
 * Providers that accept subscription OAuth AND an API key (Kimi, Grok) hold two
 * independent credentials. The app renders a per-method comparison and per-method
 * disconnect from this payload, so a single "connected" bit is not enough.
 */
describe("dual-auth providers (OAuth + API key)", () => {
  it("offers Grok both methods, with guidance and the priority rule", async () => {
    const session = await createSession();
    const xai = await providerStatus(session, "xai");

    expect(xai.methods).toEqual(["oauth", "apikey"]);
    expect(xai.connected).toBe(false);
    expect(xai.connectedMethods).toEqual([]);
    // The UI cannot invent this copy — the choice changes what the user is billed.
    const guidance = xai.methodGuidance as { method: string; billing: string }[];
    expect(guidance.map((g) => g.method)).toEqual(["oauth", "apikey"]);
    expect(String(xai.priorityNote)).toMatch(/first/i);
  }, 90_000);

  it("reports which method is connected and which one requests will use", async () => {
    const session = await createSession();
    await request("POST", "/auth/apikey", {
      session,
      body: { provider: "xai", key: "xai-test-key" },
    });

    const xai = await providerStatus(session, "xai");
    expect(xai.connected).toBe(true);
    // Key only: it is both connected and active, and OAuth is still on offer.
    expect(xai.connectedMethods).toEqual(["apikey"]);
    expect(xai.activeMethod).toBe("apikey");
    expect(xai.oauthExhaustedUntil).toBeUndefined();
  }, 90_000);

  it("disconnects one method without dropping the other", async () => {
    const session = await createSession();
    // Write both credentials directly: an OAuth login needs a real browser, and
    // what matters here is the two-credential state the app has to manage.
    await fs.writeFile(
      path.join(tmpHome, ".ezcoder", "auth.json"),
      JSON.stringify({
        xai: { accessToken: "key", refreshToken: "", expiresAt: Date.now() + 1_000_000 },
        "xai-oauth": {
          accessToken: "oauth",
          refreshToken: "r",
          expiresAt: Date.now() + 1_000_000,
          baseUrl: "https://cli-chat-proxy.grok.com/v1",
        },
      }),
    );

    const both = await providerStatus(session, "xai");
    expect(both.connectedMethods).toEqual(["oauth", "apikey"]);
    // Both on file → the subscription is what actually gets used.
    expect(both.activeMethod).toBe("oauth");

    // Dropping a spent API key must not sign the user out of the subscription.
    const out = await request("POST", "/auth/logout", {
      session,
      body: { provider: "xai", method: "apikey" },
    });
    expect(out.status).toBe(200);

    const after = await providerStatus(session, "xai");
    expect(after.connectedMethods).toEqual(["oauth"]);
    expect(after.connected).toBe(true);
  }, 90_000);

  it("marks models the connected keys can't run, with the key they need", async () => {
    const session = await createSession();
    const key = (accessToken: string) => ({
      accessToken,
      refreshToken: "",
      expiresAt: Date.now() + 1_000_000,
    });
    await fs.writeFile(
      path.join(tmpHome, ".ezcoder", "auth.json"),
      JSON.stringify({
        moonshot: key("sk-moonshot"),
        xiaomi: { ...key("tp-key"), baseUrl: "https://token-plan-sgp.xiaomimimo.com/v1" },
      }),
    );
    const res = await request("GET", "/models", { session });
    const models = res.json.models as { id: string; unavailable?: string }[];
    const reason = (id: string) => models.find((m) => m.id === id)?.unavailable;
    // K2.8 Preview needs the Kimi sign-in (our auth storage has no Kimi Code
    // plan key variant), so there's no key-based reason to show for it.
    // UltraSpeed runs on the Token Plan too, so a plan key is enough.
    expect(reason("mimo-v2.6-pro-ultraspeed")).toBeUndefined();
    // Models any connected key runs carry no reason.
    expect(reason("kimi-k3")).toBeUndefined();
    expect(reason("mimo-v2.6-flash")).toBeUndefined();
  }, 90_000);

  it("counts a stale Ollama credential only while Ollama serves models", async () => {
    const session = await createSession();
    await fs.writeFile(
      path.join(tmpHome, ".ezcoder", "auth.json"),
      JSON.stringify({
        "local:ollama": {
          accessToken: "local",
          refreshToken: "",
          expiresAt: Date.now() + 1_000_000,
          baseUrl: "http://127.0.0.1:11434/v1",
        },
      }),
    );
    // Holds whether or not this machine happens to be running Ollama.
    const local = await request("POST", "/local/scan", { session });
    const ollama = (
      local.json.endpoints as { id: string; reachable: boolean; models: unknown[] }[]
    ).find((e) => e.id === "ollama");
    const status = await request("GET", "/auth/status", { session });
    expect(status.json.localConnected).toBe(Boolean(ollama?.reachable && ollama.models.length));
  }, 90_000);

  it("counts a user-added local endpoint as connected without listing it as a tile", async () => {
    const session = await createSession();
    const added = await request("POST", "/local/endpoints", {
      session,
      body: { baseUrl: "http://127.0.0.1:9/v1", label: "Offline GW", apiKey: "sk-gateway" },
    });
    expect(added.status).toBe(200);
    const status = await request("GET", "/auth/status", { session });
    expect(status.status).toBe(200);
    expect(status.json.localConnected).toBe(true);
    const providers = status.json.providers as { value: string; connected: boolean }[];
    expect(providers.map((p) => p.value)).not.toContain("local");
    expect(providers.some((p) => p.connected)).toBe(false);
  }, 90_000);
});

describe("saved local model across restarts", () => {
  it("restores a local-only user's saved model once discovery finds it", async () => {
    const gateway = http.createServer((req, res) => {
      res.writeHead(req.url === "/v1/models" ? 200 : 404, { "content-type": "application/json" });
      res.end(req.url === "/v1/models" ? JSON.stringify({ data: [{ id: "free-model" }] }) : "{}");
    });
    await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", resolve));
    const gatewayPort = (gateway.address() as { port: number }).port;
    try {
      let session = await createSession();
      const added = await request("POST", "/local/endpoints", {
        session,
        body: { baseUrl: `http://127.0.0.1:${gatewayPort}/v1`, label: "GW" },
      });
      expect(added.status).toBe(200);
      const saved = `local/${(added.json.endpoint as { id: string }).id}/free-model`;
      expect((await request("POST", "/model", { session, body: { model: saved } })).status).toBe(
        200,
      );

      const running = daemon!;
      await new Promise<void>((resolve) => {
        running.once("close", () => resolve());
        running.kill("SIGKILL");
      });
      await startDaemon();
      session = await createSession();

      // Boot picks a model before discovery; the saved one returns after the scan.
      let model = "";
      for (const deadline = Date.now() + 15_000; model !== saved && Date.now() < deadline;) {
        model = String((await request("GET", "/state", { session })).json.model);
        if (model !== saved) await new Promise((r) => setTimeout(r, 100));
      }
      expect(model).toBe(saved);
    } finally {
      await new Promise<void>((resolve) => gateway.close(() => resolve()));
    }
  }, 90_000);
});

describe("starting a goal by typing", () => {
  it("starts a briefing goal when the user types to start it, not when they ask (#133)", async () => {
    const session = await createSession();
    const created = await request("POST", "/goals", {
      session,
      body: { name: "Typed start", goal: "Write hello.txt", context: [tmpProject] },
    });
    expect(created.status).toBe(200);
    const goalDir = path.join(
      tmpHome,
      ".ezcoder",
      "goals",
      (created.json.goal as { id: string }).id,
    );
    const opened = await request("POST", "/session", { body: { mode: "code", cwd: goalDir } });
    const goalSession = opened.json.sessionId as string;
    const startedAt = async (): Promise<unknown> =>
      (
        JSON.parse(await fs.readFile(path.join(goalDir, "goal.json"), "utf8")) as {
          startedAt?: unknown;
        }
      ).startedAt;

    await request("POST", "/prompt", {
      session: goalSession,
      body: { text: "Should we start the goal now?" },
    });
    expect(await startedAt()).toBeUndefined();

    await request("POST", "/prompt", {
      session: goalSession,
      body: { text: "Start the goal now" },
    });
    expect(typeof (await startedAt())).toBe("string");
  }, 90_000);
});

describe("a new window after picking a local model", () => {
  it("opens on the saved local model in a folder it has never seen (#133)", async () => {
    const gateway = http.createServer((req, res) => {
      res.writeHead(req.url === "/v1/models" ? 200 : 404, { "content-type": "application/json" });
      res.end(req.url === "/v1/models" ? JSON.stringify({ data: [{ id: "free-model" }] }) : "{}");
    });
    await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", resolve));
    const gatewayPort = (gateway.address() as { port: number }).port;
    const otherFolder = await fs.mkdtemp(path.join(os.tmpdir(), "ez-other-folder-"));
    extraDirs.push(otherFolder);
    try {
      let session = await createSession();
      const added = await request("POST", "/local/endpoints", {
        session,
        body: { baseUrl: `http://127.0.0.1:${gatewayPort}/v1`, label: "GW" },
      });
      const saved = `local/${(added.json.endpoint as { id: string }).id}/free-model`;
      expect((await request("POST", "/model", { session, body: { model: saved } })).status).toBe(
        200,
      );

      const running = daemon!;
      await new Promise<void>((resolve) => {
        running.once("close", () => resolve());
        running.kill("SIGKILL");
      });
      await startDaemon();
      // A goal window, or any project opened for the first time, has no per-folder pick.
      const opened = await request("POST", "/session", {
        body: { mode: "code", cwd: otherFolder },
      });
      expect(opened.status).toBe(200);
      session = opened.json.sessionId as string;

      let model = "";
      for (const deadline = Date.now() + 15_000; model !== saved && Date.now() < deadline;) {
        model = String((await request("GET", "/state", { session })).json.model);
        if (model !== saved) await new Promise((r) => setTimeout(r, 100));
      }
      expect(model).toBe(saved);
    } finally {
      await new Promise<void>((resolve) => gateway.close(() => resolve()));
    }
  }, 90_000);
});

describe("a run started right at boot", () => {
  it("waits for the saved local model instead of running on the fallback (#133)", async () => {
    const chatModels: string[] = [];
    let slowModels = false;
    const gateway = http.createServer((req, res) => {
      if (req.url === "/v1/models") {
        // Slower than the prompt below, like a goal's kickoff beating the scan.
        setTimeout(
          () => {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ data: [{ id: "free-model" }] }));
          },
          slowModels ? 700 : 0,
        );
        return;
      }
      if (req.url === "/v1/chat/completions") {
        let body = "";
        req.on("data", (chunk: Buffer) => (body += chunk.toString()));
        req.on("end", () => {
          chatModels.push(String((JSON.parse(body) as { model?: unknown }).model));
          res.writeHead(200, { "content-type": "text/event-stream" });
          const chunk = (d: unknown): void => void res.write(`data: ${JSON.stringify(d)}\n\n`);
          chunk({ id: "x", choices: [{ index: 0, delta: { role: "assistant", content: "ok" } }] });
          chunk({ id: "x", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
          res.end("data: [DONE]\n\n");
        });
        return;
      }
      res.writeHead(404).end("{}");
    });
    await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", resolve));
    const gatewayPort = (gateway.address() as { port: number }).port;
    try {
      let session = await createSession();
      const added = await request("POST", "/local/endpoints", {
        session,
        body: { baseUrl: `http://127.0.0.1:${gatewayPort}/v1`, label: "GW" },
      });
      const saved = `local/${(added.json.endpoint as { id: string }).id}/free-model`;
      expect((await request("POST", "/model", { session, body: { model: saved } })).status).toBe(
        200,
      );

      const running = daemon!;
      await new Promise<void>((resolve) => {
        running.once("close", () => resolve());
        running.kill("SIGKILL");
      });
      slowModels = true;
      await startDaemon();
      session = await createSession();
      expect((await request("POST", "/prompt", { session, body: { text: "hi" } })).status).toBe(
        202,
      );

      for (const deadline = Date.now() + 15_000; chatModels.length === 0;) {
        if (Date.now() > deadline) throw new Error("the prompt never reached the local model");
        await new Promise((r) => setTimeout(r, 100));
      }
      expect(chatModels[0]).toBe("free-model");
    } finally {
      await new Promise<void>((resolve) => gateway.close(() => resolve()));
    }
  }, 90_000);
});

it("no longer exposes standalone Antigravity routes", async () => {
  expect((await request("POST", "/antigravity", { body: { action: "connect" } })).status).toBe(404);
  expect((await request("GET", "/antigravity/events?connectionId=retired")).status).toBe(404);
});

describe("Gemini AI Studio", () => {
  const neon = "gemini-4-neon";

  it("ignores legacy sign-ins, clears the retired Google sign-in on logout, and leaves the current model alone", async () => {
    const existing = {
      gemini: {
        accessToken: "legacy-gemini-token",
        refreshToken: "r",
        expiresAt: Date.now() + 1_000_000,
      },
      xai: { accessToken: "other-key", refreshToken: "", expiresAt: Date.now() + 1_000_000 },
    };
    const retiredSignIn = {
      accessToken: "retired-google-token",
      refreshToken: "retired-refresh",
      expiresAt: Date.now() - 1,
      projectId: "proj-1",
    };
    const authPath = path.join(tmpHome, ".ezcoder", "auth.json");
    await fs.writeFile(
      authPath,
      JSON.stringify({ ...existing, "gemini-antigravity": retiredSignIn }),
    );
    const session = await createSession();
    const state = await request("GET", "/state", { session });
    expect(state.json.provider).toBe("xai");
    const geminiModels = async () => {
      const res = await request("GET", "/models", { session });
      expect(res.status).toBe(200);
      return (res.json.models as { provider: string; id: string }[])
        .filter((m) => m.provider === "gemini")
        .map((m) => m.id);
    };
    // Gemini offers only an AI Studio key; neither legacy entry counts as connected.
    expect(await providerStatus(session, "gemini")).toMatchObject({
      methods: ["apikey"],
      connected: false,
      connectedMethods: [],
    });
    expect(await geminiModels()).toEqual([]);

    const otherWindow = await createSession();
    const stream = await openEventStream(otherWindow);
    const connected = await request("POST", "/auth/apikey", {
      session,
      body: { provider: "gemini", key: "test-ai-studio-key" },
    });
    expect(connected.status).toBe(200);
    await waitFor(() => stream.types.includes("models_change"));
    expect(await providerStatus(otherWindow, "gemini")).toMatchObject({
      methods: ["apikey"],
      connected: true,
      connectedMethods: ["apikey"],
      activeMethod: "apikey",
      methodGuidance: expect.arrayContaining([
        expect.objectContaining({
          method: "apikey",
          billing: expect.stringMatching(/credits.*cost extra/),
        }),
      ]),
    });
    expect(await geminiModels()).toContain(neon);
    expect((await request("GET", "/state", { session })).json).toMatchObject({
      provider: "xai",
      model: state.json.model,
    });
    const stored = JSON.parse(await fs.readFile(authPath, "utf8"));
    expect(stored).toMatchObject({
      ...existing,
      // Never read or refreshed, so it stays exactly as it was.
      "gemini-antigravity": retiredSignIn,
      "gemini-api": {
        accessToken: "test-ai-studio-key",
        refreshToken: "",
        baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      },
    });

    stream.types.length = 0;
    expect(
      (await request("POST", "/auth/logout", { session, body: { provider: "gemini" } })).status,
    ).toBe(200);
    await waitFor(() => stream.types.includes("models_change"));
    expect(await providerStatus(otherWindow, "gemini")).toMatchObject({
      connected: false,
      connectedMethods: [],
    });
    expect(await geminiModels()).toEqual([]);
    // Logout clears the key and the retired Google sign-in; the older `gemini` entry stays.
    expect(JSON.parse(await fs.readFile(authPath, "utf8"))).toEqual(existing);
  }, 90_000);

  it("runs Gemini in Code, Goals, Chat and Motion through the normal picker and tool loop", async () => {
    const running = daemon!;
    await new Promise<void>((resolve) => {
      running.once("close", () => resolve());
      running.kill("SIGKILL");
    });
    const entry = path.join(path.dirname(SIDECAR), "with-gemini-fixture.mjs");
    // Install after the bundled transport captures the real fetch, before any sessions open.
    await fs.writeFile(
      entry,
      `await import(${JSON.stringify(pathToFileURL(SIDECAR).href)});\nawait import(${JSON.stringify(new URL("./test-support/gemini-fetch.mjs", import.meta.url).href)});\n`,
    );
    const authPath = path.join(tmpHome, ".ezcoder", "auth.json");
    const legacy = {
      accessToken: "legacy-gemini-token",
      refreshToken: "legacy-refresh",
      expiresAt: Date.now() + 1_000_000,
    };
    await fs.writeFile(authPath, JSON.stringify({ gemini: legacy }));
    await fs.writeFile(path.join(tmpProject, "gemini-fixture.txt"), "local fixture\n");
    await startDaemon(entry);
    const code = await createSession();
    const goalResponse = await request("POST", "/goals", {
      session: code,
      body: { name: "Gemini fixture", goal: "Exercise the existing model picker." },
    });
    expect(goalResponse.status).toBe(200);
    const goal = await createSession("code", (goalResponse.json.goal as { path: string }).path);
    const pin = () =>
      request("POST", "/goal/critter-model", { session: goal, body: { model: neon } });
    expect(await pin()).toMatchObject({
      status: 400,
      json: { error: expect.stringMatching(/Connect gemini first/) },
    });

    const loggedOut = await openEventStream(code);
    // Even a caller bypassing the picker cannot run with an OAuth-only auth file.
    expect((await request("POST", "/model", { session: code, body: { model: neon } })).status).toBe(
      200,
    );
    expect(
      (await request("POST", "/prompt", { session: code, body: { text: "Check missing key." } }))
        .status,
    ).toBe(202);
    await waitFor(() => loggedOut.types.includes("run_end"));
    expect(loggedOut.frames.find((frame) => frame.type === "run_end")?.data?.failed).toBe(true);
    expect(loggedOut.frames.find((frame) => frame.type === "error")?.data).toEqual(
      expect.objectContaining({ message: expect.stringMatching(/not logged in to gemini/i) }),
    );
    expect(JSON.parse(await fs.readFile(authPath, "utf8"))).toEqual({ gemini: legacy });

    expect(
      (
        await request("POST", "/auth/apikey", {
          session: code,
          body: { provider: "gemini", key: "test-ai-studio-key" },
        })
      ).status,
    ).toBe(200);
    expect(await pin()).toMatchObject({ status: 200, json: { critterModel: neon } });

    for (const [workspace, session] of [
      ["Code", code],
      ["Goals", goal],
      ["Chat", await createSession("chat")],
      ["Motion", await createSession("motion")],
    ] as const) {
      const models = await request("GET", "/models", { session });
      expect(models.status, workspace).toBe(200);
      expect(models.json.models, workspace).toContainEqual({
        id: neon,
        name: "Gemini 4 Neon",
        provider: "gemini",
      });
      expect(
        await request("POST", "/model", { session, body: { model: neon } }),
        workspace,
      ).toMatchObject({
        status: 200,
        json: { provider: "gemini", model: neon },
      });
      const stream = await openEventStream(session);
      const isCode = workspace === "Code";
      const prompt = await request("POST", "/prompt", {
        session,
        body: { text: isCode ? "Run the fixture tool call." : "Stream the fixture reply." },
      });
      expect(prompt.status, workspace).toBe(202);
      await waitFor(() => stream.types.includes("run_end"));
      expect(
        stream.frames.filter((frame) => frame.type === "error"),
        workspace,
      ).toEqual([]);
      expect(stream.frames.find((frame) => frame.type === "run_end")?.data?.failed, workspace).toBe(
        false,
      );
      expect(
        stream.frames
          .filter((frame) => frame.type === "text_delta")
          .map((frame) => frame.data?.text)
          .join(""),
        workspace,
      ).toContain("Gemini fixture complete.");
      if (isCode) {
        expect(stream.frames.find((frame) => frame.type === "tool_call_start")?.data).toMatchObject(
          { name: "read", toolCallId: "fixture-read" },
        );
        expect(stream.frames.find((frame) => frame.type === "tool_call_end")?.data).toMatchObject({
          isError: false,
          result: expect.stringContaining("local fixture"),
        });
      }
    }
  }, 120_000);
});
