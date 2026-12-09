import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AgentEvent, AgentTool } from "@prestyj/agent";
import type { Message } from "@prestyj/ai";
import { setProviderCatalog } from "@prestyj/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { fakeAgy } from "./__fixtures__/fake-agy.js";
import { AgyLiveSession, isEzToolTitle, type AgyRunOptions } from "./agy-loop.js";
import { agyActiveSessions, agySuspension, resetAgyLimits, setAgyMaxSessions } from "./limits.js";

let cwd: string;
let binary: string;
const sessions: AgyLiveSession[] = [];

beforeEach(async () => {
  cwd = await mkdtemp(path.join(os.tmpdir(), "ez-agy-loop-"));
  binary = await fakeAgy(cwd, "agent");
});

afterEach(async () => {
  for (const session of sessions.splice(0)) session.close("test");
  setProviderCatalog("antigravity", undefined);
  resetAgyLimits();
  await rm(cwd, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

function live(): AgyLiveSession {
  const session = new AgyLiveSession({ cwd, binary, agentDir: cwd });
  sessions.push(session);
  return session;
}

const echo: AgentTool = {
  name: "echo",
  description: "Echo text back",
  parameters: z.object({ text: z.string() }),
  execute: (args) => `echo: ${(args as { text: string }).text}`,
};
const bash: AgentTool = {
  name: "bash",
  description: "Run a shell command",
  parameters: z.object({ command: z.string() }),
  execute: () => "ran",
};

function options(overrides: Partial<AgyRunOptions> = {}): AgyRunOptions {
  return {
    model: "antigravity/default",
    tools: [echo, bash],
    system: "You are EZ Coder.",
    decidePermission: async () => true,
    ...overrides,
  };
}

async function collect(
  session: AgyLiveSession,
  messages: Message[],
  opts: AgyRunOptions,
): Promise<AgentEvent[]> {
  const events: AgentEvent[] = [];
  for await (const event of session.run(messages, opts)) events.push(event);
  return events;
}

const history = (text: string): Message[] => [
  { role: "system", content: "You are EZ Coder." },
  { role: "user", content: text },
];

async function prompts(): Promise<string[]> {
  return (await readFile(path.join(cwd, "acp-prompts.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as string);
}

describe("isEzToolTitle", () => {
  it("recognises agy's names for calls to our ez server only", () => {
    for (const title of ["ez/echo", "mcp__ez__echo", "ez.echo", "echo (ez MCP Server)"])
      expect(isEzToolTitle(title)).toBe(true);
    for (const title of ["Read README.md", "ezra/echo", undefined, "Run command"])
      expect(isEzToolTitle(title)).toBe(false);
  });
});

describe("AgyLiveSession", () => {
  it("serves ez tools over MCP, leaves out agy's native ones, and records a paired transcript", async () => {
    const session = live();
    const messages = history('use ez echo {"text":"hi"}');
    const events = await collect(session, messages, options());

    expect(JSON.parse(await readFile(path.join(cwd, "mcp-tools.json"), "utf8"))).toEqual(["echo"]);
    const start = events.find((e) => e.type === "tool_call_start");
    expect(start).toMatchObject({ name: "echo", args: { text: "hi" } });
    expect(events.filter((e) => e.type === "tool_call_start")).toHaveLength(1);
    expect(events.filter((e) => e.type === "text_delta").map((e) => e.text)).toEqual([
      "tool said: echo: hi",
    ]);
    expect(events.at(-1)).toMatchObject({ type: "agent_done", totalTurns: 2 });

    const [first] = await prompts();
    expect(first).toContain("<ez_context>");
    expect(first).toContain("You are EZ Coder.");
    expect(first?.endsWith('use ez echo {"text":"hi"}')).toBe(true);

    const added = messages.slice(2);
    expect(added.map((m) => m.role)).toEqual(["assistant", "tool", "assistant"]);
    const callId = (added[0]!.content as { type: string; id: string }[])[0]!.id;
    expect(added[1]).toMatchObject({
      content: [{ toolCallId: callId, content: "echo: hi", isError: false }],
    });
    expect(added[2]).toMatchObject({ content: [{ type: "text", text: "tool said: echo: hi" }] });
  });

  it("maps agy's native tools and thinking, and sends only new messages on the next run", async () => {
    const session = live();
    const messages = history("native");
    const events = await collect(session, messages, options());
    expect(events.find((e) => e.type === "tool_call_start")).toMatchObject({
      name: "agy_read",
      args: { title: "Read README.md", path: "README.md" },
    });
    expect(events.find((e) => e.type === "tool_call_end")).toMatchObject({
      result: "# Readme",
      isError: false,
    });
    expect(messages.slice(2).map((m) => m.role)).toEqual(["assistant", "tool", "assistant"]);
    expect(messages[2]).toMatchObject({
      content: [
        { type: "thinking", text: "Reading" },
        { type: "tool_call", name: "agy_read" },
      ],
    });

    messages.push({ role: "user", content: "again" });
    await collect(session, messages, options());
    expect((await prompts())[1]).toBe("again");
    expect(messages.at(-1)).toMatchObject({ content: [{ type: "text", text: "agy: again" }] });
  });

  it("answers permissions through the decision callback", async () => {
    const decide = vi.fn(async () => false);
    const session = live();
    const messages = history("ask rm -rf build");
    await collect(session, messages, options({ decidePermission: decide }));
    expect(decide).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "execute", rawInput: { command: "rm -rf build" } }),
      expect.objectContaining({ title: "Run command" }),
      expect.any(AbortSignal),
    );
    expect(messages.at(-1)).toMatchObject({ content: [{ type: "text", text: "rejected" }] });

    messages.push({ role: "user", content: "ask ls" });
    await collect(session, messages, options());
    expect(messages.at(-1)).toMatchObject({ content: [{ type: "text", text: "approved" }] });
  });

  it("ends the run on suspension without retrying and blocks new agy starts", async () => {
    const session = live();
    await expect(collect(session, history("suspend"), options())).rejects.toMatchObject({
      code: "suspended",
    });
    expect(agySuspension()).toMatch(/Terms of Service/);
    expect((await prompts()).length).toBe(1);
    session.close("test");
    await expect(collect(live(), history("hello"), options())).rejects.toMatchObject({
      code: "suspended",
    });
  });

  it("reports quota errors without retrying", async () => {
    await expect(collect(live(), history("quota"), options())).rejects.toMatchObject({
      code: "quota",
    });
    expect((await prompts()).length).toBe(1);
  });

  it("ends the run when agy crashes, frees the slot, and the next run reloads the session", async () => {
    const first = live();
    const messages = history("exit");
    let sessionId: string | undefined;
    await expect(
      collect(first, messages, options({ onSessionId: (id) => (sessionId = id) })),
    ).rejects.toThrow(/exited unexpectedly \(exit code 17\)/);
    expect(first.closed).toBe(true);
    expect(agyActiveSessions()).toBe(0);
    expect((await prompts()).length).toBe(1);

    messages.push({ role: "user", content: "hello" });
    await collect(live(), messages, options({ resume: sessionId }));
    const sessionsLog = (await readFile(path.join(cwd, "acp-sessions.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { method: string });
    expect(sessionsLog.map((entry) => entry.method)).toEqual(["session/new", "session/load"]);
    // The unanswered message goes again with the new one; a reloaded session gets no context.
    expect((await prompts()).at(-1)).toBe("exit\n\nhello");
  });

  it("stops at the process limit instead of queueing", async () => {
    setAgyMaxSessions(1);
    const held = live();
    await collect(held, history("hello"), options());
    await expect(collect(live(), history("hello"), options())).rejects.toMatchObject({
      code: "busy",
    });
  });

  it("cancels the prompt on abort and pairs the unfinished step", async () => {
    const controller = new AbortController();
    const session = live();
    const messages = history("wait");
    const events: AgentEvent[] = [];
    for await (const event of session.run(messages, options({ signal: controller.signal }))) {
      events.push(event);
      if (event.type === "text_delta") controller.abort();
    }
    expect(events.some((e) => e.type === "agent_done")).toBe(false);
    expect(messages.at(-1)).toMatchObject({
      role: "assistant",
      content: [{ type: "text", text: "waiting" }],
    });
    expect(session.alive).toBe(true);
  });
});
