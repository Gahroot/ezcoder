import type { PlayChannel, PlayRiskyKind } from "@prestyj/protocol";
import { projectAutoApproveOf, readChannels } from "./play-channels.js";
import type { PlayRisk } from "./play-gate.js";
import { playRoot } from "./play-store.js";

/**
 * Whether a plain Play job's risky step may run without asking: the project's
 * auto-approve switch, or the channel's own Ask switches. Read from
 * `channels.json` at each step, so a switch the user turns off applies to the
 * very next step, in running jobs and their sub-agents alike.
 *
 * Temp-folder deletes follow the project's switch only. Steps with no kind
 * (payments, credential changes, deleting other data outside a branch) always ask; so does a kind the user already said no to in this job.
 * Objective jobs never come here: their approvals are the ledger's.
 */

/** A step a switch can cover. Temp deletes have no Ask switch of their own. */
export type PlayStepKind = PlayRiskyKind | "temp-delete";

/** The kind of step the user can allow, or null when it always asks. */
export function playRiskKind(risk: PlayRisk): PlayStepKind | null {
  switch (risk.cls) {
    case "push":
      return risk.step.includes("deleting a remote branch") ? "branch-delete" : "push";
    case "merge":
      return "merge";
    case "deploy":
      return "deploy";
    case "external":
      return "external";
    case "destructive":
      if (risk.temp) return "temp-delete";
      // Only branch deletes are a switch; reset --hard, rm outside, DROP, repo deletes always ask.
      return risk.step.includes("deleting a branch (git branch") ? "branch-delete" : null;
    case "dependency":
      return /\b(?:installing|removing) .+ \(/.test(risk.step) ? "install" : "deps";
    case "credential":
      // A project's .env file is a switch; logins, keys, git credentials and keychains are not.
      return /^editing \.env(?:\.[^/\\\s]+)?$/.test(risk.step) ? "env" : null;
    case "financial":
      return null;
  }
}

export type PlayStepAllowance =
  /** The project's auto-approve switch is on. */
  | "project"
  /** The channel allows this kind (its Ask switch is off). */
  | "channel"
  | null;

/** Whether a step of `kind` runs without asking, from a channel as stored. */
export function playStepAllowance(
  channel: Pick<PlayChannel, "folders" | "allowSteps" | "autoApprove" | "objectiveId"> | undefined,
  project: string,
  kind: PlayStepKind | null,
  deniedInJob: ReadonlySet<PlayStepKind> = new Set(),
): PlayStepAllowance {
  if (!channel || channel.objectiveId || kind === null || deniedInJob.has(kind)) return null;
  if (projectAutoApproveOf(channel, project)) return "project";
  return kind !== "temp-delete" && channel.allowSteps.includes(kind) ? "channel" : null;
}

/** Where a plain job runs: its channel and project, and the folder holding Play's files. */
export interface PlayJobScope {
  agentDir: string;
  channelId: string;
  project: string;
}

async function channelOf(scope: PlayJobScope): Promise<PlayChannel | undefined> {
  const channels = await readChannels(playRoot(scope.agentDir)).catch(() => []);
  return channels.find((c) => c.id === scope.channelId);
}

/** `playStepAllowance`, read fresh from the channel's file. An unreadable file asks. */
export async function readPlayStepAllowance(
  scope: PlayJobScope,
  kind: PlayStepKind | null,
  deniedInJob?: ReadonlySet<PlayStepKind>,
): Promise<PlayStepAllowance> {
  if (kind === null) return null;
  return playStepAllowance(await channelOf(scope), scope.project, kind, deniedInJob);
}

/** Every one of a call's risky steps the switches don't allow. */
export async function unallowedSteps<T extends PlayRisk & { kind?: PlayStepKind }>(
  scope: PlayJobScope,
  risk: T,
  deniedInJob?: ReadonlySet<PlayStepKind>,
): Promise<(T | PlayRisk)[]> {
  const channel = await channelOf(scope);
  const steps: (PlayRisk & { kind?: PlayStepKind })[] = [risk, ...(risk.more ?? [])];
  return steps.filter(
    (s) => !playStepAllowance(channel, scope.project, s.kind ?? playRiskKind(s), deniedInJob),
  );
}

/** The first of a call's risky steps the switches don't allow, or null when they allow them all. */
export async function firstUnallowedStep<T extends PlayRisk & { kind?: PlayStepKind }>(
  scope: PlayJobScope,
  risk: T,
  deniedInJob?: ReadonlySet<PlayStepKind>,
): Promise<T | PlayRisk | null> {
  return (await unallowedSteps(scope, risk, deniedInJob))[0] ?? null;
}

/** Whether the project's auto-approve switch is on right now (plan review skips the user). */
export async function readProjectAutoApprove(scope: PlayJobScope): Promise<boolean> {
  const channel = await channelOf(scope);
  return Boolean(channel && !channel.objectiveId && projectAutoApproveOf(channel, scope.project));
}

/** exit_plan's answer when the project's switch is on: nobody reviews the plan. */
export const PLAY_PLAN_AUTO_APPROVED =
  "Plan auto-approved: this project's auto-approve switch is on in Play, so nobody reviews it. " +
  "Implement the plan now, then verify it. Steps that always ask (payments, credentials, " +
  "deleting data other than temp files) still ask.";

/** Environment a plain job's sub-agents carry: which channel and project's switches gate them. */
export const PLAY_CHANNEL_ENV = "EZ_PLAY_CHANNEL";
export const PLAY_PROJECT_ENV = "EZ_PLAY_PROJECT";
export const PLAY_AGENT_DIR_ENV = "EZ_PLAY_AGENT_DIR";
/** Kinds the user said no to in the job, comma-separated: they stay asked-for (refused below). */
export const PLAY_DENIED_ENV = "EZ_PLAY_DENIED";

/** A plain job's scope and denials from a sub-agent's environment, or null (objective job). */
export function playJobScopeFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): { scope: PlayJobScope; denied: Set<PlayStepKind> } | null {
  const channelId = env[PLAY_CHANNEL_ENV];
  const project = env[PLAY_PROJECT_ENV];
  const agentDir = env[PLAY_AGENT_DIR_ENV];
  if (!channelId || !project || !agentDir) return null;
  const denied = new Set((env[PLAY_DENIED_ENV] ?? "").split(",").filter(Boolean) as PlayStepKind[]);
  return { scope: { agentDir, channelId, project }, denied };
}
