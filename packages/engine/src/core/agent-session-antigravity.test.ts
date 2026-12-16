import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { AgentTool } from "@prestyj/agent";
import type * as GgCoreModule from "@prestyj/core";
import type * as McpModule from "./mcp/index.js";
import { useFakeHome } from "../test-support/fake-home.js";
import { fakeAgy } from "./antigravity/__fixtures__/fake-agy.js";
import { resetAgyLimits } from "./antigravity/limits.js";

vi.mock("@prestyj/core", async () => {
  const actual = await vi.importActual<typeof GgCoreModule>("@prestyj/core");
  return { ...actual, log: vi.fn() };
});
vi.mock("./mcp/index.js", async () => {
  const actual = await vi.importActual<typeof McpModule>("./mcp/index.js");
  return {
    ...actual,
    MCPClientManager: vi.fn(function MCPClientManagerMock() {
      return { connectAll: vi.fn(async () => []), dispose: vi.fn(async () => {}) };
    }),
  };
});

let restoreHome: (() => void) | undefined;
let tmpHome: string;
let tmpProject: string;
let savedPath: string | undefined;

const echo: AgentTool = {
  name: "echo",
  description: "Echo text back",
  parameters: z.object({ text: z.string() }),
  execute: (args) => `echo: ${(args as { text: string }).text}`,
};

/** `agy` on PATH is node itself; `agy acp` then runs the fake agent in the project. */
async function installFakeAgy(): Promise<void> {
  const node = await fakeAgy(tmpProject, "agent");
  const bin = path.join(tmpHome, "bin");
  await fs.mkdir(bin, { recursive: true });
  const target = path.join(bin, process.platform === "win32" ? "agy.exe" : "agy");
  if (process.platform === "win32") await fs.copyFile(node, target);
  else await fs.symlink(node, target);
  savedPath = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${savedPath ?? ""}`;
}

async function readLines(name: string): Promise<unknown[]> {
  const text = await fs.readFile(path.join(tmpProject, name), "utf8").catch(() => "");
  return text
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as unknown);
}

beforeEach(async () => {
  tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), "ez-agy-home-"));
  tmpProject = await fs.mkdtemp(path.join(os.tmpdir(), "ez-agy-project-"));
  restoreHome = useFakeHome(tmpHome);
  await fs.mkdir(path.join(tmpHome, ".ezcoder"), { recursive: true });
  await fs.writeFile(
    path.join(tmpHome, ".ezcoder", "auth.json"),
    JSON.stringify({ antigravity: { via: "agy" } }),
  );
  await fs.writeFile(
    path.join(tmpHome, ".ezcoder", "settings.json"),
    JSON.stringify({ autoCompact: true }),
  );
  await installFakeAgy();
});

afterEach(async () => {
  if (savedPath === undefined) delete process.env.PATH;
  else process.env.PATH = savedPath;
  restoreHome?.();
  resetAgyLimits();
  await fs.rm(tmpHome, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  await fs.rm(tmpProject, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  vi.clearAllMocks();
});

async function newSession(options: { askUser?: boolean; model?: string } = {}) {
  const { AgentSession } = await import("./agent-session.js");
  const session = new AgentSession({
    provider: "antigravity",
    model: options.model ?? "antigravity/default",
    cwd: tmpProject,
    systemPrompt: "test system prompt",
    additionalTools: [echo],
    ...(options.askUser ? { askUser: async () => ({ action: "cancel" as const }) } : {}),
  });
  await session.initialize();
  return session;
}

describe("AgentSession on Antigravity (agy)", () => {
  it("runs through agy with ez tools over MCP, then reopens the agy session after a reload", async () => {
    const session = await newSession();
    const sessionPath = session.getState().sessionPath!;
    await session.prompt('use ez echo {"text":"hi"}');

    const tools = JSON.parse(
      await fs.readFile(path.join(tmpProject, "mcp-tools.json"), "utf8"),
    ) as string[];
    expect(tools).toContain("echo");
    for (const native of ["bash", "read", "edit", "write", "grep"])
      expect(tools).not.toContain(native);
    const roles = session
      .getMessages()
      .filter((m) => m.role !== "system")
      .map((m) => m.role);
    expect(roles).toEqual(["user", "assistant", "tool", "assistant"]);
    expect(session.getMessages().at(-1)).toMatchObject({
      content: [{ type: "text", text: "tool said: echo: hi" }],
    });
    const [first] = (await readLines("acp-prompts.jsonl")) as string[];
    expect(first).toContain("test system prompt");
    await session.dispose();

    const reopened = await newSession();
    await reopened.loadSession(sessionPath);
    await reopened.prompt("hello");
    const methods = ((await readLines("acp-sessions.jsonl")) as { method: string }[]).map(
      (entry) => entry.method,
    );
    expect(methods).toEqual(["session/new", "session/load"]);
    expect((await readLines("acp-prompts.jsonl")).at(-1)).toBe("hello");
    await reopened.dispose();
  }, 30_000);

  // A Goals worker is a fresh `ezcoder --json` process: unattended, and agy's model list isn't loaded.
  it("runs a Goals-style worker on an agy model: ez tool over MCP and an auto-answered permission", async () => {
    const worker = await newSession({ model: "antigravity/neon" });
    await worker.prompt('use ez echo {"text":"goal"}');
    expect(worker.getMessages().at(-1)).toMatchObject({
      content: [{ type: "text", text: "tool said: echo: goal" }],
    });
    await worker.prompt("ask npm test");
    expect(worker.getMessages().at(-1)).toMatchObject({
      content: [{ type: "text", text: "approved" }],
    });
    const rpc = (await readLines("acp-rpc.jsonl")) as {
      method?: string;
      params?: { configId?: string; value?: string };
    }[];
    expect(rpc).toContainEqual(
      expect.objectContaining({
        method: "session/set_config_option",
        params: expect.objectContaining({ configId: "model", value: "neon" }),
      }),
    );
    await worker.dispose();
  }, 30_000);

  it("never calls agy as a model for side calls or compaction", async () => {
    const session = await newSession();
    await expect(session.enhancePrompt("make it better")).rejects.toThrow(/Antigravity/);
    await expect(session.writeCommitMessage("diff --git a b")).rejects.toThrow(/Antigravity/);
    await expect(session.prewarm()).resolves.toMatchObject({ ok: false, reason: "antigravity" });
    await expect(session.compact()).rejects.toThrow(/Antigravity/);
    await session.prompt("hello");
    expect(await readLines("acp-prompts.jsonl")).toHaveLength(1);
    await session.dispose();
  }, 30_000);

  it("blocks unsafe permission requests and follows the run's approval mode", async () => {
    const unattended = await newSession();
    await unattended.prompt("ask rm -rf /");
    expect(unattended.getMessages().at(-1)).toMatchObject({
      content: [{ type: "text", text: "rejected" }],
    });
    await unattended.prompt("ask npm test");
    expect(unattended.getMessages().at(-1)).toMatchObject({
      content: [{ type: "text", text: "approved" }],
    });
    await unattended.setPlanMode(true);
    await unattended.prompt("ask npm test");
    expect(unattended.getMessages().at(-1)).toMatchObject({
      content: [{ type: "text", text: "rejected" }],
    });
    await unattended.dispose();

    // Interactive: a person decides, and an unanswered question is a rejection.
    const interactive = await newSession({ askUser: true });
    await interactive.prompt("ask npm test");
    expect(interactive.getMessages().at(-1)).toMatchObject({
      content: [{ type: "text", text: "rejected" }],
    });
    await interactive.dispose();
  }, 30_000);
});
