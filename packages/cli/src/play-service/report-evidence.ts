import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { AgentTool } from "@prestyj/agent";
import type { PlayArtifact, PlayCriterionStatus } from "@prestyj/protocol";
import type { PlayLedger } from "@prestyj/engine/internal/core/play-ledger.js";
import type { ClaimedEvidence } from "./evidence.js";

/**
 * `report_evidence`: the coder's structured delivery report. Its claims
 * (criteria, checks it ran, risks, blockers, decisions needed) are kept as
 * claims; artifacts (screenshots, recordings, previews, reports) are copied
 * from the job's worktree into `<playDir>/artifacts/<objectiveId>/<artifactId>`.
 */

export const REPORT_EVIDENCE_TOOL = "report_evidence";
export const ARTIFACT_MAX_BYTES = 25 * 1024 * 1024;

const STATUS = z.enum(["pass", "fail", "unknown", "claimed_pass", "claimed_fail"]);

const params = z.object({
  summary: z.string().describe("What you did and how you checked it, in a few sentences."),
  criteria: z
    .array(
      z.object({
        id: z.string().describe("Acceptance criterion id, e.g. ac1"),
        status: STATUS.describe("pass, fail or unknown (you couldn't check it)"),
        note: z.string().describe("How you know: the check, test or observation"),
      }),
    )
    .describe("One entry per acceptance criterion of this job."),
  checks: z
    .array(
      z.object({
        name: z.string(),
        command: z.string().optional(),
        exitCode: z.number().int().nullable(),
      }),
    )
    .default([])
    .describe("Checks you ran (tests, typecheck, lint, builds) with their exit codes."),
  risks: z.array(z.string()).default([]),
  blockers: z.array(z.string()).default([]),
  decisionsNeeded: z
    .array(z.string())
    .default([])
    .describe("Decisions only the operator can make (e.g. pushing, merging, deploying)."),
  artifacts: z
    .array(
      z.object({
        path: z.string().describe("A file inside this worktree"),
        kind: z.enum(["screenshot", "recording", "preview", "report", "other"]),
        name: z.string().optional(),
      }),
    )
    .default([])
    .describe("Screenshots, recordings, previews or reports to show the operator."),
});

const TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".html": "text/html",
  ".md": "text/markdown",
  ".txt": "text/plain",
  ".json": "application/json",
  ".pdf": "application/pdf",
};

/** Where an artifact's bytes live: `<playDir>/artifacts/<objectiveId>/<artifactId>`. */
export function playArtifactFile(playDir: string, objectiveId: string, artifactId: string): string {
  return path.join(playDir, "artifacts", objectiveId, artifactId);
}

function inside(outer: string, inner: string): boolean {
  const rel = path.relative(outer, inner);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function claimStatus(s: z.infer<typeof STATUS>): PlayCriterionStatus {
  if (s === "pass" || s === "claimed_pass") return "claimed_pass";
  if (s === "fail" || s === "claimed_fail") return "claimed_fail";
  return "unknown";
}

/** Copy one artifact from the worktree and record it; an error string when refused. */
async function saveArtifact(
  ledger: PlayLedger,
  ids: { objectiveId: string; jobId: string },
  worktree: string,
  item: { path: string; kind: PlayArtifact["kind"]; name?: string },
): Promise<PlayArtifact | string> {
  const root = await fs.realpath(worktree);
  let src: string;
  try {
    src = await fs.realpath(path.resolve(root, item.path));
  } catch {
    return `${item.path}: not found`;
  }
  if (!inside(root, src)) return `${item.path}: outside this worktree`;
  const stat = await fs.stat(src);
  if (!stat.isFile()) return `${item.path}: not a file`;
  if (stat.size > ARTIFACT_MAX_BYTES) return `${item.path}: larger than 25 MB`;
  const dir = path.join(ledger.playDir, "artifacts", ids.objectiveId);
  await fs.mkdir(dir, { recursive: true });
  const staged = path.join(dir, `.incoming-${ids.jobId}-${Date.now()}`);
  await fs.copyFile(src, staged);
  const artifact = ledger.addArtifact({
    objectiveId: ids.objectiveId,
    jobId: ids.jobId,
    name: (item.name ?? path.basename(src)).slice(0, 200),
    kind: item.kind,
    bytes: stat.size,
    contentType: TYPES[path.extname(src).toLowerCase()] ?? "application/octet-stream",
  });
  await fs.rename(staged, playArtifactFile(ledger.playDir, ids.objectiveId, artifact.id));
  return artifact;
}

export function createReportEvidenceTool(deps: {
  ledger: PlayLedger;
  objectiveId: string;
  jobId: string;
  worktree: string;
  /** The criteria ids this job covers (others are ignored). */
  criteria: readonly string[];
  onReport: (claimed: ClaimedEvidence) => void;
}): AgentTool<typeof params> {
  return {
    name: REPORT_EVIDENCE_TOOL,
    description:
      "Report this Play job's delivery evidence once you're done (or blocked): a summary, each acceptance criterion's result, the checks you ran with exit codes, risks, blockers, decisions the operator must make, and artifacts (screenshots, recordings, reports) by path inside your worktree. Your report is recorded as a claim; the operator verifies.",
    parameters: params,
    execute: async (args) => {
      const ids = { objectiveId: deps.objectiveId, jobId: deps.jobId };
      const saved: string[] = [];
      const problems: string[] = [];
      for (const item of args.artifacts.slice(0, 20)) {
        const result = await saveArtifact(deps.ledger, ids, deps.worktree, item);
        if (typeof result === "string") problems.push(result);
        else saved.push(result.id);
      }
      const known = new Set(deps.criteria);
      const claimed: ClaimedEvidence = {
        summary: args.summary,
        criteria: args.criteria
          .filter((c) => known.has(c.id))
          .map((c) => ({ id: c.id, status: claimStatus(c.status), note: c.note })),
        checks: args.checks.map((c) => ({
          name: c.name,
          ...(c.command ? { command: c.command } : {}),
          exitCode: c.exitCode,
        })),
        risks: args.risks,
        blockers: args.blockers,
        decisionsNeeded: args.decisionsNeeded,
        artifacts: saved,
      };
      deps.onReport(claimed);
      const missing = deps.criteria.filter((id) => !args.criteria.some((c) => c.id === id));
      return [
        `Evidence recorded (${claimed.criteria.length} criteria, ${claimed.checks.length} checks, ${saved.length} artifacts).`,
        missing.length ? `Not reported (recorded as unknown): ${missing.join(", ")}.` : "",
        problems.length ? `Artifacts not saved: ${problems.join("; ")}.` : "",
      ]
        .filter(Boolean)
        .join("\n");
    },
  };
}
