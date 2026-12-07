import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { AgentTool } from "@prestyj/agent";
import type { PlayArtifact, PlayCriterionStatus } from "@prestyj/protocol";
import type { PlayLedger } from "@prestyj/engine/internal/core/play-ledger.js";
import { sanitizeText, type ClaimedEvidence } from "./evidence.js";
import { sniffContentType } from "./routes.js";

/**
 * `report_evidence`: the coder's structured delivery report. Its claims
 * (criteria, checks it ran, risks, blockers, decisions needed) are kept as
 * claims; artifact files (image, video, report: type sniffed from the bytes,
 * ≤ 25 MB) are copied from the job's worktree into
 * `<playDir>/artifacts/<objectiveId>/<artifactId>`; a preview is a URL kept
 * as a link and never fetched.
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
        kind: z
          .enum(["image", "video", "report", "preview", "screenshot", "recording", "other"])
          .describe(
            "image (png/jpeg/webp/gif), video (mp4/mov/webm), report (pdf/md/txt/html) or preview (a URL)",
          ),
        path: z
          .string()
          .optional()
          .describe("image, video or report: a file inside this worktree (≤ 25 MB)"),
        url: z
          .string()
          .optional()
          .describe(
            "preview only: an http(s) URL, e.g. a local dev server or deploy preview (stored as a link)",
          ),
        name: z.string().optional(),
        caption: z.string().optional().describe("What it shows, in a sentence"),
        criterionId: z
          .string()
          .optional()
          .describe("The acceptance criterion it is evidence for, e.g. ac1"),
      }),
    )
    .default([])
    .describe(
      "Visual evidence for the operator: screenshots, recordings, test-run reports, preview links.",
    ),
});

type ArtifactInput = z.infer<typeof params>["artifacts"][number];
type ArtifactClass = "image" | "video" | "report";

const TEXT = ["text/plain; charset=utf-8", "application/json"];

/**
 * Allowed artifact files: the sniffed type (from the bytes) must match the
 * extension. Text files are only allowed as md, txt or html reports.
 */
const ALLOWED: Record<string, { cls: ArtifactClass; type: string; sniffed: string[] }> = {
  ".png": { cls: "image", type: "image/png", sniffed: ["image/png"] },
  ".jpg": { cls: "image", type: "image/jpeg", sniffed: ["image/jpeg"] },
  ".jpeg": { cls: "image", type: "image/jpeg", sniffed: ["image/jpeg"] },
  ".webp": { cls: "image", type: "image/webp", sniffed: ["image/webp"] },
  ".gif": { cls: "image", type: "image/gif", sniffed: ["image/gif"] },
  ".mp4": { cls: "video", type: "video/mp4", sniffed: ["video/mp4"] },
  ".m4v": { cls: "video", type: "video/mp4", sniffed: ["video/mp4"] },
  ".mov": { cls: "video", type: "video/quicktime", sniffed: ["video/quicktime", "video/mp4"] },
  ".webm": { cls: "video", type: "video/webm", sniffed: ["video/webm"] },
  ".pdf": { cls: "report", type: "application/pdf", sniffed: ["application/pdf"] },
  ".md": { cls: "report", type: "text/markdown", sniffed: TEXT },
  ".markdown": { cls: "report", type: "text/markdown", sniffed: TEXT },
  ".txt": { cls: "report", type: "text/plain", sniffed: TEXT },
  ".log": { cls: "report", type: "text/plain", sniffed: TEXT },
  ".html": { cls: "report", type: "text/html", sniffed: TEXT },
  ".htm": { cls: "report", type: "text/html", sniffed: TEXT },
};

/** The kind an artifact is recorded as: legacy kinds map onto image | video | report. */
function kindFor(requested: ArtifactInput["kind"], cls: ArtifactClass): ArtifactClass | string {
  if (requested === "screenshot")
    return cls === "image" ? "image" : "a screenshot must be an image";
  if (requested === "recording") return cls === "video" ? "video" : "a recording must be a video";
  if (requested === "other") return cls;
  if (requested === "preview") return "a preview is a url, not a file";
  return requested === cls ? cls : `a ${requested} can't be a ${cls} file`;
}

/** A preview link: http(s), no credentials, no secrets, ≤ 2 KB. Never fetched. */
export function checkPreviewUrl(raw: string, secrets: readonly string[] = []): string | null {
  if (raw.length > 2048) return "url longer than 2 KB";
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return "not a valid url";
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return "only http(s) urls";
  if (u.username || u.password) return "url carries credentials";
  if (sanitizeText(raw, secrets, 4096) !== raw) return "url carries a secret or token";
  return null;
}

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

async function readHead(file: string): Promise<Buffer> {
  const fh = await fs.open(file, "r");
  try {
    const buf = Buffer.alloc(512);
    const { bytesRead } = await fh.read(buf, 0, 512, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

/** Copy one artifact from the worktree (or record a preview link); an error string when refused. */
async function saveArtifact(
  ledger: PlayLedger,
  ids: { objectiveId: string; jobId: string },
  worktree: string,
  item: ArtifactInput,
  extra: { caption?: string; criterionId?: string },
  secrets: readonly string[],
): Promise<PlayArtifact | string> {
  if (item.kind === "preview") {
    if (!item.url) return "preview: url is required";
    const bad = checkPreviewUrl(item.url, secrets);
    if (bad) return `${item.url.slice(0, 80)}: ${bad}`;
    return ledger.addArtifact({
      objectiveId: ids.objectiveId,
      jobId: ids.jobId,
      name: sanitizeText(item.name ?? new URL(item.url).host, secrets, 200),
      kind: "preview",
      bytes: 0,
      contentType: "text/uri-list",
      url: item.url,
      ...extra,
    });
  }
  if (!item.path) return `${item.kind}: path is required`;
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
  const allowed = ALLOWED[path.extname(src).toLowerCase()];
  if (!allowed) {
    return `${item.path}: not an allowed type (png, jpeg, webp, gif, mp4, mov, webm, pdf, md, txt, html)`;
  }
  const sniffed = sniffContentType(await readHead(src));
  if (!allowed.sniffed.includes(sniffed)) {
    return `${item.path}: its contents aren't ${allowed.type}`;
  }
  const kind = kindFor(item.kind, allowed.cls);
  if (kind !== "image" && kind !== "video" && kind !== "report") return `${item.path}: ${kind}`;
  const dir = path.join(ledger.playDir, "artifacts", ids.objectiveId);
  await fs.mkdir(dir, { recursive: true });
  const staged = path.join(dir, `.incoming-${ids.jobId}-${Date.now()}`);
  await fs.copyFile(src, staged);
  // The copy is what's served: check its size again (the file may have grown).
  const copied = await fs.stat(staged);
  if (copied.size > ARTIFACT_MAX_BYTES) {
    await fs.rm(staged, { force: true });
    return `${item.path}: larger than 25 MB`;
  }
  const artifact = ledger.addArtifact({
    objectiveId: ids.objectiveId,
    jobId: ids.jobId,
    name: sanitizeText(item.name ?? path.basename(src), secrets, 200),
    kind,
    bytes: copied.size,
    contentType: allowed.type,
    ...extra,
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
  /** Values that must never reach artifact names, captions or links. */
  secrets?: readonly string[];
}): AgentTool<typeof params> {
  return {
    name: REPORT_EVIDENCE_TOOL,
    description:
      "Report this Play job's delivery evidence once you're done (or blocked): a summary, each acceptance criterion's result, the checks you ran with exit codes, risks, blockers, decisions the operator must make, and artifacts the operator can see on their phone: image, video or report files inside your worktree (png, jpeg, webp, gif, mp4, mov, webm, pdf, md, txt, html; ≤ 25 MB) or a preview URL, each with a caption and the criterionId it shows. Your report is recorded as a claim; the operator verifies.",
    parameters: params,
    execute: async (args) => {
      const ids = { objectiveId: deps.objectiveId, jobId: deps.jobId };
      const saved: string[] = [];
      const problems: string[] = [];
      const known = new Set(deps.criteria);
      const secrets = deps.secrets ?? [];
      for (const item of args.artifacts.slice(0, 20)) {
        const extra: { caption?: string; criterionId?: string } = {};
        if (item.caption?.trim()) extra.caption = sanitizeText(item.caption.trim(), secrets, 500);
        if (item.criterionId) {
          if (known.has(item.criterionId)) extra.criterionId = item.criterionId;
          else problems.push(`${item.criterionId} isn't one of this job's criteria (not linked)`);
        }
        const result = await saveArtifact(deps.ledger, ids, deps.worktree, item, extra, secrets);
        if (typeof result === "string") problems.push(result);
        else saved.push(result.id);
      }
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
