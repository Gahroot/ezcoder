import path from "node:path";
import type { AgentTool } from "@prestyj/agent";
import type {
  AskQuestion,
  AskUserRequest,
  AskUserResult,
  LateAskAnswer,
} from "@prestyj/engine/internal/core/ask-user.js";
import {
  PLAY_AGENT_DIR_ENV,
  PLAY_CHANNEL_ENV,
  PLAY_DENIED_ENV,
  PLAY_PROJECT_ENV,
  playRiskKind,
  unallowedSteps,
  type PlayStepKind,
} from "@prestyj/engine/internal/core/play-auto-approve.js";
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
import { PLAY_HELPER_ENV } from "./risky-gate.js";
import { RISKY_TOOLS, riskyCalls, riskyToolCall, type RiskyCalls } from "./risky-tool-call.js";

/**
 * The gate around a Play coder's tools, in code (not the prompt):
 * - Play's and Pew's secrets (service.json, operators.json, the ledger, ~/.pew2) are refused.
 * - Risky steps (push, merge, deploy/publish, destructive, credential, dependency,
 *   external comms, financial) wait for the operator. An objective job raises an
 *   ApprovalRequest through the broker and waits until it's answered or expires
 *   (expiry denies); a plain Play job asks in the app, unless the project's
 *   auto-approve switch or the channel's Ask switch allows that kind (read at
 *   each step, so turning one off applies at once). A kind the user said no to
 *   in a plain job keeps asking there; its sub-agents get the same switches.
 *   A yes after the ask's deadline lets that exact call through once.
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
  /** Re-check after every wait, especially approval waits. */
  active?: () => boolean;
  /** A local reviewer of returned Fleet work can only run bounded checks. */
  checkingOnly?: () => boolean;
  beginCheck?: (command: string) => Promise<((result: unknown) => Promise<void>) | undefined>;
  broker: PlayApprovalBroker;
  /** How long the job waits for an answer (default 24 h). */
  ttlMs?: number;
  /** A class was denied (or expired) in this job: the captain hears it. */
  onDenied?: (risk: PlayRisk) => void;
}

/** What the Play service's scheduler passes when it opens an objective job's coder. */
export type PlayJobGateInput = Omit<PlayGateJob, "sessionId">;

/**
 * Asks the user about a step. "deferred": no answer by the deadline, so the step
 * doesn't run; `onLate` takes a later answer and returns what to tell the agent.
 */
export type AskStep = (
  step: string,
  detail: string,
  onLate: (approved: boolean) => string,
) => Promise<boolean | "deferred">;

const saidYes = (answer: unknown): boolean =>
  typeof answer === "string" && /^y(es)?\b/i.test(answer.trim());

/** A plain coder's approval cards, and the way a late answer to one gets back to the gate. */
export function createStepAsks(
  project: string,
  park: (request: AskUserRequest) => Promise<AskUserResult>,
): { askUser: AskStep; late: (late: LateAskAnswer) => LateAskAnswer } {
  const waiting = new WeakMap<AskQuestion[], (approved: boolean) => string>();
  return {
    askUser: async (step, detail, onLate) => {
      const questions: AskQuestion[] = [
        {
          id: "approve",
          kind: "confirm",
          question: `Allow the ${path.basename(project)} coder: ${step}?`,
          detail,
        },
      ];
      waiting.set(questions, onLate);
      const result = await park({ questions });
      if (result.action === "deferred") return "deferred";
      return result.action === "answer" && saidYes(result.answers.approve);
    },
    late: (late) => {
      const onLate = waiting.get(late.prompt.questions);
      return onLate ? { ...late, note: onLate(saidYes(late.answers.approve)) } : late;
    },
  };
}

export interface PlayCoderGateDeps {
  project: string;
  /** The coder session's cwd (the worktree for objective jobs). */
  cwd: () => string;
  job?: PlayGateJob;
  /** A plain Play job's question to the user: true when approved. */
  askUser: AskStep;
  /** A plain Play job's channel: its switches let steps run without asking. Absent: always ask. */
  channelId?: string;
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
  /** Environment for the coder's child agents: they run under the same gate. */
  childEnv: Record<string, string> | undefined;
}

/** The older classifier's step, read as a class. */
function legacyClass(kind: PlayStepKind): PlayRiskClass {
  if (kind === "push") return "push";
  if (kind === "merge") return "merge";
  if (kind === "branch-delete") return "destructive";
  if (kind === "env") return "credential";
  return "dependency";
}

/** A risky step; the older classifier also knows which switch covers it. */
type GatedRisk = PlayRisk & { kind?: PlayStepKind };

/**
 * The risky steps a built-in tool call takes, or null: Play's classifier, plus
 * what the older one finds (also inside saved scripts). Each needs its own yes.
 */
export async function playStepOf(
  name: string,
  args: unknown,
  cwd: string,
  worktree?: string,
  olderSteps: RiskyCalls["check"] = (tool, input) => riskyToolCall(tool, input, cwd),
): Promise<GatedRisk | null> {
  const risk = await classifyToolCall(name, args, cwd, worktree ? { worktree } : {});
  const covered = new Set(risk ? [risk, ...(risk.more ?? [])].map(playRiskKind) : []);
  const older: GatedRisk[] = (await olderSteps(name, args))
    .filter((s) => !covered.has(s.kind))
    .map((s) => ({ cls: legacyClass(s.kind), step: s.label, kind: s.kind }));
  const [first, ...more] = risk ? [risk, ...(risk.more ?? []), ...older] : older;
  if (!first) return null;
  return more.length > 0 ? { ...first, more } : first;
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

  // A plain job's switches: its channel and project, read fresh at each step.
  const scope =
    !job && deps.channelId && deps.agentDir
      ? { agentDir: deps.agentDir, channelId: deps.channelId, project: deps.project }
      : null;
  // Kinds the user said no to in this job: no switch turns them into a yes later on.
  const deniedInJob = new Set<PlayStepKind>();
  // Calls approved after their ask's deadline: each runs once, unchanged.
  const lateApproved = new Set<string>();
  // Follows a shell kept between calls, so saved scripts are read from the right folder.
  let tracked: { cwd: string; calls: RiskyCalls } | null = null;
  const callsIn = (cwd: string): RiskyCalls => {
    if (tracked?.cwd !== cwd) tracked = { cwd, calls: riskyCalls(cwd) };
    return tracked.calls;
  };

  const decide = async (
    risk: GatedRisk,
    detail: string,
    call: string,
    signal: AbortSignal | undefined,
  ): Promise<string | null> => {
    if (!job) {
      if (lateApproved.delete(call)) {
        deps.log?.("risky step approved earlier, after its deadline", { step: risk.step });
        return null;
      }
      const held: GatedRisk[] = scope
        ? await unallowedSteps(scope, risk, deniedInJob)
        : [risk, ...(risk.more ?? [])];
      if (held.length === 0) {
        deps.log?.("risky step allowed by the user's switches", { step: risk.step });
        return null;
      }
      const step = [...new Set(held.map((s) => s.step))].join(" and ");
      const kinds = held.map((s) => s.kind ?? playRiskKind(s)).filter((k) => k !== null);
      const answer = await deps.askUser(step, detail, (approved) => {
        deps.log?.(approved ? "risky step approved late" : "risky step refused late", { step });
        if (approved) {
          lateApproved.add(call);
          return (
            "(Approved, once. It didn't run while it waited. If it's still needed, make exactly " +
            "the same call again and it runs without asking; a different one asks again.)\n\n" +
            `The call: ${detail}`
          );
        }
        for (const kind of kinds) deniedInJob.add(kind);
        return "(Not approved: it didn't run. Leave it undone and don't try another way.)";
      });
      if (answer === "deferred") {
        deps.log?.("risky step unanswered", { step });
        return `Error: Blocked by Play: the user hasn't answered whether to allow ${step}, so it didn't run. Don't retry it or try another way: carry on without it and say so in your reply. A later answer arrives as a message starting "Late answer to:".`;
      }
      deps.log?.(answer ? "risky step approved" : "risky step blocked", { step });
      if (!answer) for (const kind of kinds) deniedInJob.add(kind);
      return answer
        ? null
        : `Error: Blocked by Play: the user didn't approve ${step}. Carry on without it and say so in your reply.`;
    }
    const steps = [risk, ...(risk.more ?? [])];
    const denied = job.broker.deniedClasses(job.jobId);
    const spent = steps.find((s) => denied.includes(s.cls));
    if (spent) {
      deps.log?.("risky step auto-denied", {
        step: spent.step,
        cls: spent.cls,
        jobId: job.jobId,
      });
      return `Error: Blocked by Play: ${spent.step} (${spent.cls}) was already ${PLAY_DENIED_MESSAGE}.`;
    }
    // One card per class, in turn: the call runs only once every one is approved.
    for (const cls of new Set(steps.map((s) => s.cls))) {
      const same = steps.filter((s) => s.cls === cls);
      const step = [...new Set(same.map((s) => s.step))].join(" and ");
      const outcome = await job.broker.requestRisky(
        {
          objectiveId: job.objectiveId,
          jobId: job.jobId,
          channelId: job.channelId,
          sessionId: job.sessionId(),
          project: deps.project,
          riskClass: cls,
          summary: step,
          detail,
          why: `The coder for ${path.basename(deps.project)} wants to run ${step}.`,
          consequence: CONSEQUENCE[cls],
          blocksDelivery: false,
        },
        signal,
      );
      deps.log?.("risky step answered", { step, cls, outcome });
      if (outcome === "approved") continue;
      if (outcome === "cancelled")
        return `Error: Blocked by Play: the job was stopped before ${step} was answered.`;
      const refused: PlayRisk = { cls, step };
      deps.onDenied?.(refused);
      job.onDenied?.(refused);
      const how = outcome === "expired" ? "not answered in time, so it is " : "";
      return `Error: Blocked by Play: ${step} (${cls}) was ${how}${PLAY_DENIED_MESSAGE}.`;
    }
    return null;
  };

  const guard = (
    tool: AgentTool,
    classify: (args: unknown) => Promise<GatedRisk | null>,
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
      const stopped = () => context?.signal?.aborted || job?.active?.() === false;
      const reviewRefusal =
        "Error: Only local verification checks are allowed on returned Fleet work.";
      const refusal = "Error: Blocked by Play: this job run is no longer authorized.";
      const risk = await classify(args);
      if (stopped()) return refusal;
      if (risk && job?.checkingOnly?.()) return reviewRefusal;
      if (risk) {
        const command = tool.name === "bash" ? (args as { command?: unknown }).command : args;
        const call = JSON.stringify([tool.name, cwd, command]);
        const refused = await decide(risk, detailOf(tool.name, args, cwd), call, context?.signal);
        if (refused) return refused;
      }
      const bash = args as { command?: string; run_in_background?: boolean; persist?: boolean };
      const record =
        tool.name === "bash" &&
        !bash.run_in_background &&
        !bash.persist &&
        typeof bash.command === "string"
          ? await job?.beginCheck?.(bash.command.trim())
          : undefined;
      if (stopped()) return refusal;
      if (job?.checkingOnly?.() && !record) return reviewRefusal;
      const result = await callsIn(cwd).run(tool.name, args, () => tool.execute(args, context));
      await record?.(result);
      return result;
    },
  });

  return {
    wrapTool: (tool) =>
      guard(
        tool,
        (args) =>
          RISKY_TOOLS.has(tool.name)
            ? playStepOf(tool.name, args, deps.cwd(), job?.worktree, callsIn(deps.cwd()).check)
            : Promise.resolve(null),
        RISKY_TOOLS.has(tool.name),
      ),
    wrapMcpTool: (tool) =>
      guard(tool, (args) => Promise.resolve(classifyMcpCall(tool.name, args)), true),
    childEnv: job
      ? { [PLAY_JOB_GATE_ENV]: "1", ...PLAY_HELPER_ENV }
      : scope
        ? plainChildEnv(scope, deniedInJob)
        : undefined,
  };
}

/**
 * A plain job's sub-agents: gated like the coder, by the same switches. The
 * denials are read when each sub-agent starts (spread at spawn), not when the
 * job starts.
 */
function plainChildEnv(
  scope: { agentDir: string; channelId: string; project: string },
  denied: ReadonlySet<PlayStepKind>,
): Record<string, string> {
  const env: Record<string, string> = {
    [PLAY_JOB_GATE_ENV]: "1",
    ...PLAY_HELPER_ENV,
    [PLAY_CHANNEL_ENV]: scope.channelId,
    [PLAY_PROJECT_ENV]: scope.project,
    [PLAY_AGENT_DIR_ENV]: scope.agentDir,
  };
  Object.defineProperty(env, PLAY_DENIED_ENV, {
    enumerable: true,
    get: () => [...denied].join(","),
  });
  return env;
}
