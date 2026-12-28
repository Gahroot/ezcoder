import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { AgentTool } from "@prestyj/agent";
import { createMemoryApprovalBroker } from "@prestyj/engine/internal/core/play-approvals.js";
import {
  addChannelFolder,
  createChannel,
  updateChannel,
} from "@prestyj/engine/internal/core/play-channels.js";
import { playRoot } from "@prestyj/engine/internal/core/play-store.js";
import { createAskUserBridge, formatLateAnswer } from "@prestyj/engine/internal/core/ask-user.js";
import { createPlayCoderGate, createStepAsks } from "./job-gate.js";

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

  it("a call taking two kinds of risky step needs an approval for each", async () => {
    const { broker, gate } = objectiveGate();
    const ran: unknown[] = [];
    const bash = gate.wrapTool(fakeTool("bash", ran));
    const command = "npm install left-pad && git push";
    const answer = async (decision: "approve" | "deny") => {
      await vi.waitFor(() => expect(broker.list("pending")).not.toHaveLength(0));
      const [req, ...others] = broker.list("pending");
      expect(others).toEqual([]);
      broker.answer(req!.approvalId, decision, "phone");
      return req!.riskClass;
    };

    const refused = bash.execute({ command }, ctx);
    const first = await answer("approve");
    const second = await answer("deny");
    expect([first, second].sort()).toEqual(["dependency", "push"]);
    expect(await refused).toMatch(/denied by operator/);
    expect(ran).toHaveLength(0);

    const fresh = objectiveGate();
    const run = fresh.gate.wrapTool(fakeTool("bash", ran)).execute({ command }, ctx);
    for (let i = 0; i < 2; i++) {
      await vi.waitFor(() => expect(fresh.broker.list("pending")).toHaveLength(1));
      expect(ran).toHaveLength(0);
      fresh.broker.answer(fresh.broker.list("pending")[0]!.approvalId, "approve", "phone");
    }
    expect(await run).toBe("ran");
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
    expect(gate.childEnv).toEqual({ EZ_PLAY_JOB_GATE: "1", EZ_PLAY_HELPER: "1" });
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
    expect(askUser).toHaveBeenCalledWith(
      expect.stringContaining("publish"),
      "npm publish",
      expect.any(Function),
    );
    expect(gate.childEnv).toBeUndefined();
    expect(await bash.execute({ command: "pnpm test" }, ctx)).toBe("ran");
  });
});

it("checks the run again after approval before dispatching a tool", async () => {
  let active = true;
  const broker = createMemoryApprovalBroker();
  const gate = createPlayCoderGate({
    project: "/repos/app",
    cwd: () => worktree,
    askTimeoutMs: 1000,
    askUser: async () => false,
    job: {
      objectiveId: "o",
      jobId: "j",
      channelId: "ch",
      worktree,
      sessionId: () => "s",
      broker,
      active: () => active,
    },
  });
  const ran: unknown[] = [];
  const pending = gate.wrapTool(fakeTool("bash", ran)).execute({ command: "git push" }, ctx);
  await flush();
  broker.answer(broker.list("pending")[0]!.approvalId, "approve", "phone");
  active = false;
  expect(await pending).toMatch(/no longer authorized/);
  expect(ran).toHaveLength(0);
});

describe("Play coder gate, plain job: the project's auto-approve switch", () => {
  // A temporary Play folder per test: nothing reads or writes ~/.ezcoder.
  let agentDir: string;
  let root: string;
  let web: string;
  let api: string;
  let channelId: string;

  beforeEach(async () => {
    agentDir = await fs.mkdtemp(path.join(os.tmpdir(), "ez-play-job-auto-"));
    root = playRoot(agentDir);
    web = path.join(agentDir, "work", "web");
    api = path.join(agentDir, "work", "api");
    await fs.mkdir(web, { recursive: true });
    await fs.mkdir(api, { recursive: true });
    const made = await createChannel(root, { name: "Crew" });
    if (!made.ok) throw new Error(made.error);
    channelId = made.value.id;
    await addChannelFolder(root, channelId, web);
    await addChannelFolder(root, channelId, api);
  });

  afterEach(async () => {
    await fs.rm(agentDir, { recursive: true, force: true });
  });

  // One captain job's coder, as the sidecar builds it; askUser stands in for the app's card.
  const coder = (project: string, answer = false) => {
    const askUser = vi.fn(async () => answer);
    const gate = createPlayCoderGate({
      project,
      cwd: () => project,
      agentDir,
      channelId,
      askTimeoutMs: 1000,
      askUser,
    });
    const ran: unknown[] = [];
    return { askUser, ran, gate, bash: gate.wrapTool(fakeTool("bash", ran)) };
  };
  const deploy = { command: "vercel deploy --prod" };

  it("off (the default): a Vercel deploy asks, even with every channel Ask switch off", async () => {
    await updateChannel(root, channelId, {
      allowSteps: {
        push: true,
        merge: true,
        "branch-delete": true,
        install: true,
        deps: true,
        env: true,
      },
    });
    const { askUser, bash, ran } = coder(web);
    expect(await bash.execute(deploy, ctx)).toMatch(/didn't approve vercel deploy/);
    expect(askUser).toHaveBeenCalledWith(
      "vercel deploy",
      "vercel deploy --prod",
      expect.any(Function),
    );
    expect(ran).toHaveLength(0);
    // Turning the channel's Deploys switch off now lets it through.
    await updateChannel(root, channelId, { allowSteps: { deploy: true } });
    expect(await coder(web).bash.execute(deploy, ctx)).toBe("ran");
  });

  it("on: the deploy runs without asking, in a running job and a new one, for that project only", async () => {
    const running = coder(web);
    await updateChannel(root, channelId, { autoApprove: { folder: web, on: true } });
    expect(await running.bash.execute(deploy, ctx)).toBe("ran");
    expect(running.askUser).not.toHaveBeenCalled();
    // A new captain job (a new coder gate, reading the saved file) is covered too.
    const next = coder(web);
    expect(await next.bash.execute({ command: "git push origin main" }, ctx)).toBe("ran");
    expect(next.askUser).not.toHaveBeenCalled();
    // Payments always ask; the project next door still asks for its deploy.
    expect(await next.bash.execute({ command: "stripe charges create" }, ctx)).toMatch(/Blocked/);
    expect(next.askUser).toHaveBeenCalledTimes(1);
    const other = coder(api);
    expect(await other.bash.execute(deploy, ctx)).toMatch(/Blocked/);
    expect(other.askUser).toHaveBeenCalledTimes(1);
    // Its sub-agents carry the same scope, so they're gated by the same switch.
    expect(next.gate.childEnv).toMatchObject({
      EZ_PLAY_JOB_GATE: "1",
      EZ_PLAY_CHANNEL: channelId,
      EZ_PLAY_PROJECT: web,
      EZ_PLAY_AGENT_DIR: agentDir,
    });
  });

  it("a no in the job stays a no after the switch goes on; revoking applies at the next step", async () => {
    const job = coder(web);
    expect(await job.bash.execute(deploy, ctx)).toMatch(/didn't approve/);
    await updateChannel(root, channelId, { autoApprove: { folder: web, on: true } });
    expect(await job.bash.execute(deploy, ctx)).toMatch(/didn't approve/);
    expect(job.askUser).toHaveBeenCalledTimes(2);
    expect({ ...job.gate.childEnv }).toMatchObject({ EZ_PLAY_DENIED: "deploy" });

    const fresh = coder(web);
    expect(await fresh.bash.execute(deploy, ctx)).toBe("ran");
    await updateChannel(root, channelId, { autoApprove: { folder: web, on: false } });
    expect(await fresh.bash.execute(deploy, ctx)).toMatch(/didn't approve/);
    expect(fresh.askUser).toHaveBeenCalledTimes(1);
  });

  it("an objective job in a project whose switch is on still waits for the phone's approval", async () => {
    await updateChannel(root, channelId, { autoApprove: { folder: web, on: true } });
    const broker = createMemoryApprovalBroker();
    const askUser = vi.fn(async () => true);
    // As the sidecar builds it: the channel and Play folder are passed for every coder.
    const gate = createPlayCoderGate({
      project: web,
      cwd: () => worktree,
      agentDir,
      channelId,
      askTimeoutMs: 1000,
      askUser,
      job: {
        objectiveId: "po_1",
        jobId: "pj_1",
        channelId,
        worktree,
        sessionId: () => "s",
        broker,
      },
    });
    const ran: unknown[] = [];
    const run = gate.wrapTool(fakeTool("bash", ran)).execute(deploy, ctx);
    await flush();
    const [req] = broker.list("pending");
    expect(req?.riskClass).toBe("deploy");
    expect(ran).toHaveLength(0);
    broker.answer(req!.approvalId, "deny", "phone");
    expect(await run).toMatch(/Blocked/);
    expect(ran).toHaveLength(0);
    expect(askUser).not.toHaveBeenCalled();
  });

  it("on: temp files go without asking, but never carry another delete along", async () => {
    const temp = `rm -r ${path.join(os.tmpdir(), "pj")}`;
    expect(await coder(web).bash.execute({ command: temp }, ctx)).toMatch(/didn't approve/);
    await updateChannel(root, channelId, { autoApprove: { folder: web, on: true } });
    const { askUser, bash } = coder(web);
    expect(await bash.execute({ command: `${temp}; ls` }, ctx)).toBe("ran");
    expect(askUser).not.toHaveBeenCalled();
    for (const first of [temp, "git push"]) {
      const command = `${first}; rm -rf ~/work`;
      expect(await bash.execute({ command }, ctx)).toMatch(/didn't approve/);
      expect(askUser).toHaveBeenLastCalledWith(
        "removing ~/work (rm)",
        command,
        expect.any(Function),
      );
    }
  });

  it("a yes after the deadline lets that exact call through once", async () => {
    const prompts: string[] = [];
    const messages: string[] = [];
    const asks = createAskUserBridge({
      timeoutMs: 5,
      broadcast: (prompt) => prompts.push(prompt.id),
      onLateAnswer: (late) => messages.push(formatLateAnswer(stepAsks.late(late))),
    });
    const stepAsks = createStepAsks(web, asks.park);
    const ran: unknown[] = [];
    const gate = createPlayCoderGate({
      project: web,
      cwd: () => web,
      agentDir,
      channelId,
      askTimeoutMs: 1000,
      askUser: stepAsks.askUser,
    });
    const bash = gate.wrapTool(fakeTool("bash", ran));
    const command = "rm -rf ~/old";
    expect(await bash.execute({ command }, ctx)).toMatch(/hasn't answered/);
    asks.settle(prompts[0]!, { action: "answer", answers: { approve: "Yes" } });
    expect(messages[0]).toContain(`The call: ${command}`);
    // A different command still asks; the approved one runs, then asks again.
    expect(await bash.execute({ command: "rm -rf ~/other" }, ctx)).toMatch(/hasn't answered/);
    expect(await bash.execute({ command }, ctx)).toBe("ran");
    expect(prompts).toHaveLength(2);
    expect(await bash.execute({ command }, ctx)).toMatch(/hasn't answered/);
    expect(ran).toHaveLength(1);
    asks.settle(prompts[2]!, { action: "answer", answers: { approve: "No" } });
    expect(messages[1]).toContain("Not approved");
  });

  it("the coder can't switch itself on by writing Play's channel file", async () => {
    const { bash, ran } = coder(web);
    const file = path.join(root, "channels.json");
    expect(await bash.execute({ command: `sed -i '' 's/a/b/' ${file}` }, ctx)).toMatch(
      /Refused by Play/,
    );
    expect(ran).toHaveLength(0);
  });
});
