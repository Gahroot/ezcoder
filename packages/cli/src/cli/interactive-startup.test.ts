import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { main } from "../cli.js";
import { getAppPaths } from "@prestyj/engine/internal/config.js";
import { AuthStorage } from "@prestyj/core";
import { getDefaultModel } from "@prestyj/core";
import { SessionManager } from "@prestyj/engine/internal/core/session-manager.js";
import { renderApp } from "../ui/render.js";
import { renderSessionSelector } from "../ui/sessions.js";
import { formatUserError } from "../utils/error-handler.js";
import type * as ModShared from "./shared.js";
import type * as ModIndex from "@prestyj/engine/internal/core/mcp/index.js";
import type * as ModOverflow from "@prestyj/engine/internal/tools/overflow.js";
import type * as ModCheckpointStore from "@prestyj/engine/internal/core/checkpoint-store.js";
import type * as ModInternalDiagnostics from "@prestyj/engine/internal/core/internal-diagnostics.js";

vi.mock("@prestyj/engine/internal/core/auto-update.js", () => ({
  checkAndAutoUpdate: () => undefined,
}));
vi.mock("./shared.js", async (load) => ({
  ...(await load<typeof ModShared>()),
  requireInteractiveTTY: () => {},
  clearVisibleScreen: () => {},
}));
vi.mock("../ui/render.js", () => ({ renderApp: vi.fn(async () => {}) }));
vi.mock("../ui/sessions.js", () => ({ renderSessionSelector: vi.fn() }));
vi.mock("@prestyj/engine/internal/system-prompt.js", () => ({
  buildSystemPrompt: async () => "fixture system prompt",
}));
vi.mock("@prestyj/engine/internal/core/mcp/index.js", async (load) => ({
  ...(await load<typeof ModIndex>()),
  getAllMcpServers: async () => [],
}));
vi.mock("@prestyj/engine/internal/tools/index.js", () => ({
  createTools: async () => ({ tools: [], processManager: { shutdownAll: () => {} } }),
}));
vi.mock("@prestyj/engine/internal/tools/overflow.js", async (load) => ({
  ...(await load<typeof ModOverflow>()),
  cleanupToolOutputs: async () => {},
}));
vi.mock("@prestyj/engine/internal/core/checkpoint-store.js", async (load) => ({
  ...(await load<typeof ModCheckpointStore>()),
  pruneCheckpointSessions: async () => ({ removed: 0 }),
}));
vi.mock("@prestyj/engine/internal/core/internal-diagnostics.js", async (load) => ({
  ...(await load<typeof ModInternalDiagnostics>()),
  pruneDiagnosticsRecords: async () => ({ removed: 0, freedBytes: 0 }),
}));

const savedModel = "claude-haiku-5-5";
const requestedModel = "gpt-6.2-astra";
const fetch = vi.fn(async () => {
  throw new Error("Unexpected network call in CLI startup test");
});
let fixture: string;
let cwd: string;
let sessions: SessionManager;
let exitListeners: ReturnType<typeof process.listeners<"exit">>;

beforeEach(async () => {
  fixture = await mkdtemp(path.join(process.cwd(), ".cli-startup-"));
  cwd = path.join(fixture, "current");
  const home = path.join(fixture, "home");
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  vi.stubGlobal("fetch", fetch);
  vi.spyOn(process, "cwd").mockReturnValue(cwd);
  exitListeners = process.listeners("exit");
  vi.spyOn(SessionManager.prototype, "runMaintenance").mockRejectedValue(new Error("disabled"));
  vi.clearAllMocks();

  const paths = getAppPaths();
  await mkdir(paths.agentDir, { recursive: true });
  await mkdir(cwd);
  await writeFile(
    paths.settingsFile,
    JSON.stringify({
      defaultProvider: "anthropic",
      defaultModel: savedModel,
    }),
  );
  const fakeAuth = (provider: string) => ({
    accessToken: `fixture-${provider}`,
    refreshToken: "unused",
    expiresAt: Date.now() + 86_400_000,
  });
  await writeFile(
    paths.authFile,
    JSON.stringify({
      anthropic: fakeAuth("anthropic"),
      openai: fakeAuth("openai"),
      moonshot: fakeAuth("moonshot"),
    }),
  );
  sessions = new SessionManager(paths.sessionsDir);
});

afterEach(async () => {
  for (const listener of process.listeners("exit")) {
    if (!exitListeners.includes(listener)) process.off("exit", listener);
  }
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await rm(fixture, { recursive: true, force: true });
  expect(fetch).not.toHaveBeenCalled();
});

function start(...args: string[]) {
  const argv = process.argv;
  process.argv = [process.execPath, "ezcoder", ...args];
  try {
    return main();
  } finally {
    process.argv = argv;
  }
}

async function startupError(...args: string[]) {
  try {
    await start(...args);
  } catch (error) {
    return formatUserError(error);
  }
  throw new Error("Expected CLI startup to reject");
}

describe("interactive --provider and --model", () => {
  it.each([
    {
      flags: ["--provider", "openai", "--model", requestedModel],
      provider: "openai",
      model: requestedModel,
    },
    { flags: ["--provider", "openai"], provider: "openai", model: getDefaultModel("openai").id },
    { flags: ["--model", requestedModel], provider: "openai", model: requestedModel },
    { flags: ["--provider", "anthropic"], provider: "anthropic", model: savedModel },
    { flags: [], provider: "anthropic", model: savedModel },
  ])(
    "starts the first prompt with $provider/$model for $flags",
    async ({ flags, provider, model }) => {
      await start(...flags, "first prompt");
      expect(renderApp).toHaveBeenCalledOnce();
      expect(renderApp).toHaveBeenCalledWith(
        expect.objectContaining({
          provider,
          model,
          initialPrompt: "first prompt",
          apiKey: `fixture-${provider}`,
        }),
      );
    },
  );

  it.each([
    { flags: ["--provider", "unsupported"], reason: 'Unsupported --provider "unsupported"' },
    {
      flags: ["--model", "unknown-network-model"],
      reason: 'Unknown --model "unknown-network-model"',
    },
    {
      flags: ["--provider", "anthropic", "--model", requestedModel],
      reason: 'belongs to provider "openai", not "anthropic"',
    },
    { flags: ["--provider", "minimax"], reason: 'requested provider "minimax" has no sign-in' },
    {
      flags: ["--provider", "moonshot", "--model", "kimi-for-coding"],
      reason: 'Cannot authenticate model "kimi-for-coding" with provider "moonshot"',
    },
  ])("reports $reason before rendering or submitting a prompt", async ({ flags, reason }) => {
    expect(await startupError(...flags, "first prompt")).toContain(reason);
    expect(renderApp).not.toHaveBeenCalled();
    expect(await sessions.list(cwd)).toEqual([]);
  });

  it("does not switch to another authenticated provider if the explicitly selected one fails to refresh", async () => {
    const resolve = AuthStorage.prototype.resolveCredentials;
    vi.spyOn(AuthStorage.prototype, "resolveCredentials").mockImplementation(function (
      this: AuthStorage,
      provider,
      opts,
    ) {
      if (provider === "openai") return Promise.reject(new Error("fixture refresh failed"));
      return resolve.call(this, provider, opts);
    });
    expect(await startupError("--provider", "openai", "first prompt")).toContain(
      'Cannot authenticate the requested provider "openai"',
    );
    expect(renderApp).not.toHaveBeenCalled();
    // A preference (as opposed to an explicit request) still permits fallback.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await writeFile(getAppPaths().settingsFile, JSON.stringify({ defaultProvider: "openai" }));
    await start();
    expect(renderApp).toHaveBeenCalledWith(expect.objectContaining({ provider: "anthropic" }));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("switched to Anthropic"));
  });
});

describe("interactive --resume", () => {
  it("quotes the correct folder and points at the canonical session in another project", async () => {
    const project = path.join(fixture, "network team's $other project");
    const original = await sessions.create(project, "anthropic", savedModel);
    const latest = await sessions.create(project, "anthropic", savedModel, {
      generation: 1,
      conversationId: original.id,
    });
    const error = await startupError("--resume", original.id, "first prompt");
    const directoryCommand =
      process.platform === "win32"
        ? `Set-Location -LiteralPath '${project.replace(/'/g, "''")}'`
        : `cd -- '${project.replace(/'/g, "'\\''")}'`;
    expect(error).toContain(`belongs to project folder`);
    expect(error).toContain(`  ${directoryCommand}\n  ezcoder --resume '${latest.id}'`);
    expect(renderApp).not.toHaveBeenCalled();
    expect(await sessions.list(cwd)).toEqual([]);

    // The ID in the guidance resumes the same conversation from the named folder.
    vi.mocked(process.cwd).mockReturnValue(project);
    await start("--resume", latest.id, "first prompt");
    expect(renderApp).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: latest.id, initialPrompt: "first prompt" }),
    );
  });

  it("does not open another conversation for a missing ID, even with continue", async () => {
    const existing = await sessions.create(cwd, "anthropic", savedModel);
    await sessions.appendEntry(existing.path, {
      type: "message",
      id: "user-1",
      parentId: null,
      timestamp: new Date().toISOString(),
      message: { role: "user", content: "existing session" },
    });
    expect(await startupError("continue", "--resume", "missing-id", "first prompt")).toContain(
      'Session "missing-id" not found',
    );
    expect(renderApp).not.toHaveBeenCalled();
    expect((await sessions.list(cwd)).map((s) => s.id)).toEqual([existing.id]);

    await start("continue");
    expect(renderApp).toHaveBeenCalledWith(expect.objectContaining({ sessionId: existing.id }));
  });

  it("still restores a session chosen in the picker", async () => {
    const existing = await sessions.create(cwd, "anthropic", savedModel);
    await sessions.appendEntry(existing.path, {
      type: "message",
      id: "user-1",
      parentId: null,
      timestamp: new Date().toISOString(),
      message: { role: "user", content: "existing session" },
    });
    vi.mocked(renderSessionSelector).mockResolvedValue(existing.path);
    await start("sessions");
    await vi.waitFor(() =>
      expect(renderApp).toHaveBeenCalledWith(expect.objectContaining({ sessionId: existing.id })),
    );
  });
});
