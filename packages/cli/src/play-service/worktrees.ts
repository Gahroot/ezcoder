import fs from "node:fs/promises";
import path from "node:path";
import type { PlayJob } from "@prestyj/protocol";
import type { PlayLedger } from "@prestyj/engine/internal/core/play-ledger.js";
import { playGit } from "./git.js";

/**
 * Each objective job runs in its own git worktree,
 * `<worktreesRoot>/<repo>/ez-<jobshort>`, on branch `play/<objshort>/<jobkey>`,
 * started from the repository's HEAD, or from an upstream same-repo job's
 * branch when the job depends on one. The ledger records where it goes before
 * git touches anything, so a crash mid-way leaves a known path to reconcile.
 * Worktrees are never deleted here: they're the delivery.
 */

export interface JobWorktree {
  /** The repository's main checkout (git's top level). */
  root: string;
  path: string;
  branch: string;
  /** The commit the job started from. */
  base: string;
  /** The upstream job branch it started from, or null for the repo's HEAD. */
  fromBranch: string | null;
  /** True when an existing worktree (a retry, or after a restart) was reused. */
  reused: boolean;
}

/** The short form of a Play id: the last 8 characters of its random part. */
export function playShort(id: string): string {
  const body = id.includes("_") ? id.slice(id.indexOf("_") + 1) : id;
  return body.slice(-8).toLowerCase();
}

/** A job key as a branch path segment. */
export function branchSegment(key: string): string {
  const seg = key
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/\.{2,}/g, ".")
    .replace(/^[-.]+|[-.]+$/g, "")
    .replace(/\.lock$/, "")
    .slice(0, 60);
  return seg || "job";
}

export function jobBranch(objectiveId: string, key: string): string {
  return `play/${playShort(objectiveId)}/${branchSegment(key)}`;
}

export function jobWorktreePath(worktreesRoot: string, root: string, jobId: string): string {
  return path.join(worktreesRoot, path.basename(root) || "repo", `ez-${playShort(jobId)}`);
}

/** The completed same-repo job this one depends on (its branch is the start point), if any. */
export function upstreamSameRepo(job: PlayJob, siblings: readonly PlayJob[]): PlayJob | null {
  const deps = siblings.filter(
    (s) =>
      job.dependsOn.includes(s.key) &&
      s.project === job.project &&
      s.state === "completed" &&
      s.branch,
  );
  // Deterministic: the most recently finished one carries the others' work when it depended on them.
  deps.sort(
    (a, b) => (a.endedAt ?? "").localeCompare(b.endedAt ?? "") || a.key.localeCompare(b.key),
  );
  return deps[deps.length - 1] ?? null;
}

async function exists(p: string): Promise<boolean> {
  return fs.access(p).then(
    () => true,
    () => false,
  );
}

async function branchExists(root: string, branch: string): Promise<boolean> {
  return playGit(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).then(
    () => true,
    () => false,
  );
}

/** Create (or reuse) the job's worktree. Records the intent in the ledger first. */
export async function prepareJobWorktree(input: {
  ledger: PlayLedger;
  job: PlayJob;
  worktreesRoot: string;
}): Promise<JobWorktree> {
  const { ledger, job, worktreesRoot } = input;
  const root = path.resolve((await playGit(job.project, ["rev-parse", "--show-toplevel"])).trim());
  const upstream = upstreamSameRepo(job, ledger.jobsOf(job.objectiveId));
  const fromBranch = upstream?.branch ?? null;
  const startRef = fromBranch ?? "HEAD";
  const branch = jobBranch(job.objectiveId, job.key);
  const target = jobWorktreePath(worktreesRoot, root, job.jobId);

  // Intent before side effects.
  ledger.attachJob(job.jobId, { worktree: target, branch });

  let reused = false;
  if (await exists(path.join(target, ".git"))) {
    const on = (await playGit(target, ["rev-parse", "--abbrev-ref", "HEAD"])).trim();
    if (on !== branch) throw new Error(`The job's worktree ${target} is on ${on}, not ${branch}.`);
    reused = true;
  } else {
    await fs.mkdir(path.dirname(target), { recursive: true });
    if (await exists(target)) {
      throw new Error(`${target} exists and isn't a worktree; it was left as it is.`);
    }
    if (await branchExists(root, branch)) {
      await playGit(root, ["worktree", "add", target, branch]);
      reused = true;
    } else {
      const start = (await playGit(root, ["rev-parse", "--verify", `${startRef}^{commit}`])).trim();
      await playGit(root, ["worktree", "add", "-b", branch, target, start]);
    }
  }
  const real = await fs.realpath(target);
  // The start point: where the branch left its upstream (repo HEAD or the upstream job's branch).
  const base = (await playGit(root, ["merge-base", branch, startRef])).trim();
  if (real !== target) ledger.attachJob(job.jobId, { worktree: real, branch });
  return { root, path: real, branch, base, fromBranch, reused };
}
