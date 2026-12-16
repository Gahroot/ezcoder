import path from "node:path";
import type { AgentTool } from "@prestyj/agent";
import {
  PLAY_JOB_GATE_ENV,
  PLAY_UNGATED_TOOLS,
  agentLaunch,
  classifyMcpCall,
  classifyToolCall,
  playProtectedPaths,
  protectedPathHit,
  protectedRefusal,
  type PlayRisk,
  type PlayRiskClass,
} from "@prestyj/engine/internal/core/play-gate.js";
import {
  PLAY_APPROVAL_TTL_MS,
  PLAY_DENIED_MESSAGE,
  type PlayApprovalBroker,
} from "@prestyj/engine/internal/core/play-approvals.js";
import { riskyToolCall } from "./risky-steps.js";

/**
 * The gate around a Play coder's tools, in code (not the prompt):
 * - Play's and Pew's secrets (service.json, operators.json, the ledger, ~/.pew2) are refused.
 * - Risky steps (push, merge, deploy/publish, destructive, credential, dependency,
 *   external comms, financial) wait for the operator. An objective job raises an
 *   ApprovalRequest through the broker and waits until it's answered or expires
 *   (expiry denies); a plain Play job asks in the app as before.
 * - A class denied in an objective job is denied again at once, without asking.
 * - In objective jobs, fleet/goals/validate and agent CLIs from bash are refused,
 *   and child agents inherit the gate (`EZ_PLAY_JOB_GATE`).
 */

/** The objective job a coder works on (absent: a plain Play job from a channel). */
export interface PlayGateJob {
  objectiveId: string;
  jobId: string;
  channelId: string;
  worktree: string;
  sessionId: () => string;
  broker: PlayApprovalBroker;
  /** How long the job waits for an answer (default 24 h). */
  ttlMs?: number;
  /** A class was denied (or expired) in this job: the captain hears it. */
  onDenied?: (risk: PlayRisk) => void;
}

/** What the Play service's scheduler passes when it opens an objective job's coder. */
export type PlayJobGateInput = Omit<PlayGateJob, "sessionId">;

export interface PlayCoderGateDeps {
  project: string;
  /** The coder session's cwd (the worktree for objective jobs). */
  cwd: () => string;
  job?: PlayGateJob;
  /** A plain Play job's question to the user: true when approved. */
  askUser: (step: string, detail: string) => Promise<boolean>;
  /** Room added to a tool's timeout for a plain job's ask. */
  askTimeoutMs: number;
  agentDir?: string;
  log?: (message: string, data: Record<string, unknown>) => void;
  /** A class was denied in a job: the captain hears it. */
  onDenied?: (risk: PlayRisk) => void;
}

export interface PlayCoderGate {
  wrapTool: (tool: AgentTool) => AgentTool;
  wrapMcpTool: (tool: AgentTool) => AgentTool;
  /** Environment for the coder's child agents (objective jobs only). */
  childEnv: Record<string, string> | undefined;
}

const RISKY_TOOLS = new Set(["bash", "edit", "write"]);

/** The older classifier's step, read as a class. */
function legacyClass(step: string): PlayRiskClass {
  if (/push/i.test(step)) return "push";
  if (/merg/i.test(step)) return "merge";
  if (/branch/i.test(step)) return "destructive";
  if (/\.env/i.test(step)) return "credential";
  return "dependency";
}

/** The risky step a built-in tool call takes, or null: Play's classifier, then the older one. */
export async function playStepOf(
  name: string,
  args: unknown,
  cwd: string,
  worktree?: string,
): Promise<PlayRisk | null> {
  const risk = await classifyToolCall(name, args, cwd, worktree ? { worktree } : {});
  if (risk) return risk;
  const legacy = await riskyToolCall(name, args, cwd);
  return legacy ? { cls: legacyClass(legacy.label), step: legacy.label } : null;
}

const CONSEQUENCE: Record<PlayRiskClass, string> = {
  push: "Changes leave this machine and land on the remote.",
  merge: "Work is merged into a shared branch.",
  deploy: "Something is published or deployed where others see it.",
  destructive: "Data or history is deleted and may not come back.",
  credential: "Credentials or secrets change.",
  dependency: "The project's dependencies change.",
  external: "Something is sent to people or services outside this machine.",
  financial: "Money may move or be committed.",
};

function detailOf(name: string, args: unknown, cwd: string): string {
  const a = (args ?? {}) as Record<string, unknown>;
  if (name === "bash" && typeof a.command === "string") return a.command;
  if (typeof a.file_path === "string") return `${name} ${path.resolve(cwd, a.file_path)}`;
  const text = JSON.stringify(args ?? {});
  return `${name} ${text.length > 2000 ? `${text.slice(0, 2000)}…` : text}`;
}

export function createPlayCoderGate(deps: PlayCoderGateDeps): PlayCoderGate {
  const protectedPaths = playProtectedPaths(deps.agentDir);
  const job = deps.job;
  const waitMs = job ? (job.ttlMs ?? PLAY_APPROVAL_TTL_MS) : deps.askTimeoutMs;

  const decide = async (
    risk: PlayRisk,
    detail: string,
    signal: AbortSignal | undefined,
  ): Promise<string | null> => {
    if (!job) {
      const ok = await deps.askUser(risk.step, detail);
      deps.log?.(ok ? "risky step approved" : "risky step blocked", { step: risk.step });
      return ok
        ? null
        : `Error: Blocked by Play: the user didn't approve ${risk.step}. Carry on without it and say so in your reply.`;
    }
    if (job.broker.deniedClasses(job.jobId).includes(risk.cls)) {
      deps.log?.("risky step auto-denied", { step: risk.step, cls: risk.cls, jobId: job.jobId });
      return `Error: Blocked by Play: ${risk.step} (${risk.cls}) was already ${PLAY_DENIED_MESSAGE}.`;
    }
    const outcome = await job.broker.requestRisky(
      {
        objectiveId: job.objectiveId,
        jobId: job.jobId,
        channelId: job.channelId,
        sessionId: job.sessionId(),
        project: deps.project,
        riskClass: risk.cls,
        summary: risk.step,
        detail,
        why: `The coder for ${path.basename(deps.project)} wants to run ${risk.step}.`,
        consequence: CONSEQUENCE[risk.cls],
        blocksDelivery: false,
      },
      signal,
    );
    deps.log?.("risky step answered", { step: risk.step, cls: risk.cls, outcome });
    if (outcome === "approved") return null;
    if (outcome === "cancelled")
      return `Error: Blocked by Play: the job was stopped before ${risk.step} was answered.`;
    deps.onDenied?.(risk);
    job.onDenied?.(risk);
    const how = outcome === "expired" ? "not answered in time, so it is " : "";
    return `Error: Blocked by Play: ${risk.step} (${risk.cls}) was ${how}${PLAY_DENIED_MESSAGE}.`;
  };

  const guard = (
    tool: AgentTool,
    classify: (args: unknown) => Promise<PlayRisk | null>,
    mayAsk: boolean,
  ): AgentTool => ({
    ...tool,
    // Room for the operator's answer on top of the tool's own time.
    ...(mayAsk ? { timeoutMs: (tool.timeoutMs ?? 300_000) + waitMs + 30_000 } : {}),
    execute: async (args, context) => {
      const cwd = deps.cwd();
      const hit = protectedPathHit(args, cwd, protectedPaths);
      if (hit) return protectedRefusal(hit);
      if (job && PLAY_UNGATED_TOOLS.includes(tool.name)) {
        return `Error: Blocked by Play: ${tool.name} would run work outside this objective job's approval gate. Do the work in this session, or report what's needed.`;
      }
      if (job && tool.name === "bash") {
        const command = (args as { command?: unknown }).command;
        const agent = typeof command === "string" ? agentLaunch(command) : null;
        if (agent)
          return `Error: Blocked by Play: starting ${agent} from an objective job isn't allowed; use the subagent tool.`;
      }
      const risk = await classify(args);
      if (risk) {
        const refused = await decide(risk, detailOf(tool.name, args, cwd), context?.signal);
        if (refused) return refused;
      }
      return tool.execute(args, context);
    },
  });

  return {
    wrapTool: (tool) =>
      guard(
        tool,
        (args) =>
          RISKY_TOOLS.has(tool.name)
            ? playStepOf(tool.name, args, deps.cwd(), job?.worktree)
            : Promise.resolve(null),
        RISKY_TOOLS.has(tool.name),
      ),
    wrapMcpTool: (tool) =>
      guard(tool, (args) => Promise.resolve(classifyMcpCall(tool.name, args)), true),
    childEnv: job ? { [PLAY_JOB_GATE_ENV]: "1" } : undefined,
  };
}
