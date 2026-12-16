// agy asks before running its native tools (session/request_permission). These
// answers go through the same safety rules EZ Coder's own bash and write tools
// enforce, then the run's approval mode: a person decides in an interactive
// run; an unattended run (Goals, Play, Fleet) allows what no rule blocks.
import path from "node:path";
import type { AskUserHandler } from "../../tools/ask-user.js";
import { isReadOnlyCommand } from "../../tools/read-only-bash.js";
import { checkDestructiveGit } from "../destructive-git-guard.js";
import { checkPackageInstall, packageBlockMessage } from "../package-threats.js";
import { shellThreatBlockMessage } from "../shell-threats.js";
import { isCatastrophicCommand, resolveWriteGuard } from "../workspace-guard.js";
import type { AgyPermissionRequest } from "./acp-client.js";

export interface AgyPermissionContext {
  cwd: string;
  signal?: AbortSignal;
  /** Plan mode allows reads only. */
  planMode?: boolean;
  /** Extra workspace roots (`/add-dir`). */
  additionalRoots?: string[];
  allowOutsideWorkspaceWrites?: boolean;
  /** Interactive runs ask a person; without it the run allows what no rule blocks. */
  ask?: AskUserHandler;
}

export type AgyPermissionDecision =
  { allow: true; by: "user" | "policy" } | { allow: false; reason: string };

const WRITE_KINDS = new Set(["edit", "delete", "move"]);
const READ_KINDS = new Set(["read", "search", "fetch", "think"]);

function commandOf(request: AgyPermissionRequest): string | undefined {
  const input = request.rawInput;
  if (typeof input === "string") return input;
  if (!input || typeof input !== "object") return undefined;
  const { command, cmd, commandLine } = input as Record<string, unknown>;
  const value = command ?? cmd ?? commandLine;
  if (typeof value === "string") return value;
  if (Array.isArray(value) && value.every((part) => typeof part === "string"))
    return value.join(" ");
  return undefined;
}

/** A reason this request breaks one of EZ Coder's safety rules, else undefined. */
export async function agySafetyBlock(
  request: AgyPermissionRequest,
  context: AgyPermissionContext,
): Promise<string | undefined> {
  const kind = request.kind ?? "other";
  const command = kind === "execute" ? commandOf(request) : undefined;
  if (kind === "execute" && command === undefined)
    return "agy asked to run a command EZ Coder could not read, so it can't be checked.";
  if (context.planMode && !READ_KINDS.has(kind) && !(command && isReadOnlyCommand(command)))
    return "Plan mode is on: only reading is allowed until the plan is approved.";
  if (command !== undefined) {
    const blocked =
      isCatastrophicCommand(command, context.cwd) ??
      (await checkDestructiveGit(command, { cwd: context.cwd })) ??
      shellThreatBlockMessage(command) ??
      packageBlockMessage(
        await checkPackageInstall(command, { signal: context.signal, cwd: context.cwd }),
      );
    if (blocked) return blocked;
  }
  if (WRITE_KINDS.has(kind)) {
    for (const target of request.paths) {
      const guard = resolveWriteGuard(context.cwd, path.resolve(context.cwd, target), {
        allowOutsideWorkspaceWrites: context.allowOutsideWorkspaceWrites,
        additionalRoots: context.additionalRoots,
      });
      if (!guard.allowed) return guard.reason ?? `Writing ${target} is outside this project.`;
    }
  }
  return undefined;
}

/** Decide one agy permission request: safety rules first, then a person or the run's policy. */
export async function decideAgyPermission(
  request: AgyPermissionRequest,
  details: string | undefined,
  context: AgyPermissionContext,
): Promise<AgyPermissionDecision> {
  const blocked = await agySafetyBlock(request, context);
  if (blocked) return { allow: false, reason: blocked };
  if (!context.ask) return { allow: true, by: "policy" };
  const answer = await context.ask({
    questions: [
      {
        id: "agy_permission",
        question: `Allow Antigravity to ${request.title ?? "use a tool"}?`,
        kind: "choice",
        ...(details ? { detail: details.slice(0, 2000) } : {}),
        options: [
          { label: "Allow once", value: "allow" },
          { label: "Reject", value: "reject" },
        ],
        allowOther: false,
      },
    ],
  });
  if (answer.action === "answer" && answer.answers.agy_permission === "allow")
    return { allow: true, by: "user" };
  return { allow: false, reason: "Not approved." };
}
