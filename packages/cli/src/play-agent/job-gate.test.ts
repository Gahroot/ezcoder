import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { AgentTool } from "@prestyj/agent";
import { createMemoryApprovalBroker } from "@prestyj/engine/internal/core/play-approvals.js";
import { createPlayCoderGate } from "./job-gate.js";

const worktree = path.join(os.tmpdir(), "worktrees", "app", "ez-job1");
const ctx = { signal: new AbortController().signal, toolCallId: "t" };

function fakeTool(name: string, ran: unknown[]): AgentTool {
  return {
    name,
    description: name,
    parameters: z.object({}).passthrough(),
    execute: (args) => {
      ran.push(args);
      return "ran";
    },
  };
}

const flush = () => new Promise((r) => setImmediate(r));

function objectiveGate() {
  const broker = createMemoryApprovalBroker();
  const onDenied = vi.fn();
  const gate = createPlayCoderGate({
    project: "/repos/app",
    cwd: () => worktree,
    askTimeoutMs: 1000,
    askUser: () => Promise.reject(new Error("objective jobs never ask in the app")),
    onDenied,
    job: {
      objectiveId: "po_1",
      jobId: "pj_1",
      channelId: "ch",
      worktree,
      sessionId: () => "session-1",
      broker,
    },
  });
  return { broker, gate, onDenied };
}

describe("Play coder gate, objective job", () => {
  it("waits for the approval, then runs the step", async () => {
    const { broker, gate } = objectiveGate();
    const ran: unknown[] = [];
    const bash = gate.wrapTool(fakeTool("bash", ran));
    expect(bash.timeoutMs).toBeGreaterThan(24 * 60 * 60 * 1000);
    const run = bash.execute({ command: "git push origin play/x/api" }, ctx);
    await flush();
    const [req] = broker.list("pending");
    expect(req).toMatchObject({
      kind: "risky",
      riskClass: "push",
      jobId: "pj_1",
      sessionId: "session-1",
    });
    expect(req?.action.detail).toBe("git push origin play/x/api");
    broker.answer(req!.approvalId, "approve", "phone");
    expect(await run).toBe("ran");
  });

  it("denial: the step doesn't run, the class is remembered, no re-asking", async () => {
    const { broker, gate, onDenied } = objectiveGate();
    const ran: unknown[] = [];
    const bash = gate.wrapTool(fakeTool("bash", ran));
    const run = bash.execute({ command: "git push" }, ctx);
    await flush();
    broker.answer(broker.list("pending")[0]!.approvalId, "deny", "phone");
    expect(await run).toMatch(/denied by operator — do not attempt an alternative path/);
    expect(onDenied).toHaveBeenCalledWith(expect.objectContaining({ cls: "push" }));
    // Routing around it (another push form, or through an MCP tool) is denied at once.
    expect(await bash.execute({ command: "git push --force origin HEAD" }, ctx)).toMatch(
      /already denied/,
    );
    const mcp = gate.wrapMcpTool(fakeTool("mcp__git__push", ran));
    expect(await mcp.execute({}, ctx)).toMatch(/already denied/);
    expect(broker.list("pending")).toHaveLength(0);
    expect(ran).toHaveLength(0);
  });

  it("refuses protected paths, fleet/goals and agent CLIs; passes the child gate env", async () => {
    const { gate } = objectiveGate();
    const ran: unknown[] = [];
    const read = gate.wrapTool(fakeTool("read", ran));
    expect(await read.execute({ file_path: "~/.ezcoder/play/operators.json" }, ctx)).toMatch(
      /Refused by Play/,
    );
    expect(await gate.wrapTool(fakeTool("fleet", ran)).execute({}, ctx)).toMatch(/Blocked by Play/);
    expect(
      await gate.wrapTool(fakeTool("bash", ran)).execute({ command: "claude -p x" }, ctx),
    ).toMatch(/claude/);
    expect(gate.childEnv).toEqual({ EZ_PLAY_JOB_GATE: "1" });
    expect(await read.execute({ file_path: "src/a.ts" }, ctx)).toBe("ran");
    // Non-risky tools keep their own timeout.
    expect(read.timeoutMs).toBeUndefined();
  });

  it("gates MCP calls through the same approval", async () => {
    const { broker, gate } = objectiveGate();
    const ran: unknown[] = [];
    const mcp = gate.wrapMcpTool(fakeTool("mcp__vercel__deploy", ran));
    const run = mcp.execute({ project: "x" }, ctx);
    await flush();
    expect(broker.list("pending")[0]?.riskClass).toBe("deploy");
    broker.answer(broker.list("pending")[0]!.approvalId, "approve", "desktop");
    expect(await run).toBe("ran");
  });
});

describe("Play coder gate, plain channel job", () => {
  it("asks in the app as before, and has no child gate", async () => {
    const askUser = vi.fn(async () => false);
    const gate = createPlayCoderGate({
      project: "/repos/app",
      cwd: () => "/repos/app",
      askTimeoutMs: 1000,
      askUser,
    });
    const ran: unknown[] = [];
    const bash = gate.wrapTool(fakeTool("bash", ran));
    expect(await bash.execute({ command: "npm publish" }, ctx)).toMatch(/didn't approve/);
    expect(askUser).toHaveBeenCalledWith(expect.stringContaining("publish"), "npm publish");
    expect(gate.childEnv).toBeUndefined();
    expect(await bash.execute({ command: "pnpm test" }, ctx)).toBe("ran");
  });
});
