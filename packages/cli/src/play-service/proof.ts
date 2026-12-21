import type { PlayCheck, PlayJob, PlayObjectiveView } from "@prestyj/protocol";
import { completionProblem, type PlayLedger } from "@prestyj/engine/internal/core/play-ledger.js";
import { classifyVerificationCommand } from "@prestyj/engine/internal/core/verification-evidence.js";
import { playGit } from "./git.js";
import { sanitizeText } from "./evidence.js";

/** Read the actual job checkout, never the project's main checkout. Include untracked files. */
export async function cleanHead(cwd: string, branch: string): Promise<string | null> {
  try {
    const status = await playGit(cwd, [
      "status",
      "--porcelain=v2",
      "--branch",
      "--untracked-files=normal",
      "--ignore-submodules=none",
    ]);
    const lines = status.trimEnd().split("\n");
    if (lines.some((l) => !l.startsWith("# ")) || !lines.includes(`# branch.head ${branch}`))
      return null;
    return /^# branch\.oid ([0-9a-f]+)$/m.exec(status)?.[1] ?? null;
  } catch {
    return null;
  }
}

// Observe only simple foreground checks, not arbitrary successful shell commands
// (echo, git commit, pipelines, `test || true`, etc.). Never replay report text.
const SIMPLE = /^[a-z][\w.-]*(?: [\w./:@=-]+)*$/;
const NON_CHECK =
  /(?:^| )--(?:help|version|if-present|dry-run|passWithNoTests|list|collect-only)(?:[ =]|$)/i;

export function watchChecks(cwd: string, branch: string, secrets: readonly string[]) {
  const checks = new Map<string, { head: string | null; exitCode: number | null }>();
  let overflow = false;
  return {
    async begin(command: string) {
      if (
        command.length > 500 ||
        !SIMPLE.test(command) ||
        NON_CHECK.test(command) ||
        /(?:^| )ezcoder(?:-workbench)?(?: |$)/i.test(command) ||
        !classifyVerificationCommand(command).accepted
      )
        return;
      if (checks.size >= 50 && !checks.has(command)) {
        overflow = true;
        return;
      }
      const before = await cleanHead(cwd, branch);
      checks.set(command, { head: before, exitCode: null });
      return async (result: unknown) => {
        // Built-in bash prefixes the exit status itself; never parse stdout or agent messages.
        const code = typeof result === "string" ? /^Exit code: (\d+)\n/.exec(result)?.[1] : null;
        const after = await cleanHead(cwd, branch);
        checks.set(command, {
          head: before === after ? after : null,
          exitCode: code ? Number(code) : null,
        });
      };
    },
    results(head: string | null): PlayCheck[] {
      const out = [...checks].map(([cmd, result]) => {
        const command = sanitizeText(cmd, secrets, 500);
        return {
          name: command,
          command,
          observed: true,
          exitCode: head && head === result.head ? result.exitCode : null,
        };
      });
      if (overflow)
        out.push({ name: "Too many distinct checks", command: "", observed: true, exitCode: null });
      return out;
    },
  };
}

export async function proofProblem(job: PlayJob): Promise<string | null> {
  const problem = completionProblem(job);
  if (problem) return problem;
  if (
    !job.worktree ||
    !job.branch ||
    (await cleanHead(job.worktree, job.branch)) !== job.evidence?.headCommit
  )
    return "Proof stale: job HEAD or branch changed, checkout dirty or unavailable; inspect and recheck";
  return null;
}

/** A live observation for an HTTP reader. Human acceptance is historical and immutable. */
export async function reviewedView(
  ledger: PlayLedger,
  id: string,
  held: () => boolean,
): Promise<PlayObjectiveView | null> {
  const view = ledger.view(id);
  if (!view) return null;
  let current = view.jobs.length > 0;
  for (const job of view.jobs) {
    if (job.state !== "completed") {
      current = false;
      continue;
    }
    const problem = await proofProblem(job);
    if (problem) {
      current = false;
      if (held()) ledger.invalidateProof(job, problem);
    }
  }
  const latest = ledger.view(id)!;
  latest.evidence.current =
    current &&
    latest.evidenceHash === view.evidenceHash &&
    latest.proposal.acceptanceCriteria.every((c) =>
      latest.jobs.some((j) => j.criteria.includes(c.id)),
    );
  return latest;
}
