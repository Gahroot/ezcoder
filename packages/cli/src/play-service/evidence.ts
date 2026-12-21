import fs from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { redactText } from "@prestyj/ai";
import type { PlayCriterionStatus, PlayEvidenceExport, PlayJobEvidence } from "@prestyj/protocol";
import type { PlayLedger } from "@prestyj/engine/internal/core/play-ledger.js";
import { playGit } from "./git.js";

/**
 * A job's delivery evidence: what git shows (observed) merged with what the
 * coder reported through `report_evidence` (claimed). Everything is
 * sanitized before it reaches the ledger, so the export DAVE reads, and the
 * hash a `verify` grant binds, never carry secrets.
 */

export interface ObservedEvidence {
  baseCommit: string | null;
  headCommit: string | null;
  commits: { sha: string; subject: string; trailers: boolean }[];
  changedFiles: string[];
  diffStat: string;
}

/** What the coder claims, from its report_evidence call. */
export interface ClaimedEvidence {
  summary: string;
  criteria: { id: string; status: PlayCriterionStatus; note: string }[];
  checks: { name: string; command?: string; exitCode: number | null }[];
  risks: string[];
  blockers: string[];
  decisionsNeeded: string[];
  /** Artifact ids already recorded in the ledger. */
  artifacts: string[];
}

const TEXT_MAX = 2000;
const LIST_MAX = 50;
const FILES_MAX = 500;

/** Secrets out (credentials, tokens, keys, extra known secrets), bounded length. */
export function sanitizeText(
  text: string,
  secrets: readonly string[] = [],
  max = TEXT_MAX,
): string {
  let out = redactText(text, { secrets: secrets.filter((s) => s.length >= 8) });
  for (const s of secrets) if (s.length >= 8) out = out.split(s).join("[REDACTED]");
  // Hex tokens and keys of 32+ chars that aren't commit shas in context.
  // Long mixed letter+digit runs (tokens, keys); 40-hex commit shas stay.
  out = out.replace(/\b[A-Za-z0-9_-]{40,}={0,2}/g, (m) =>
    /^[0-9a-f]{40}$/.test(m) || !/\d/.test(m) || !/[A-Za-z]/.test(m) ? m : "[REDACTED]",
  );
  return out.length > max ? `${out.slice(0, max - 1)}…` : out;
}

const sanitizeList = (items: readonly string[], secrets: readonly string[]): string[] =>
  items.slice(0, LIST_MAX).map((s) => sanitizeText(s, secrets, 500));

/** Observe the job's branch with git: base..HEAD commits, changed files, diff stat. */
export async function gitEvidence(
  worktree: string,
  base: string | null,
  objectiveId: string,
): Promise<ObservedEvidence> {
  const head = (await playGit(worktree, ["rev-parse", "HEAD"]).catch(() => "")).trim() || null;
  if (!base || !head) {
    return { baseCommit: base, headCommit: head, commits: [], changedFiles: [], diffStat: "" };
  }
  const range = `${base}..${head}`;
  const log = await playGit(worktree, ["log", "--no-color", "--format=%H%x1f%s%x1f%B%x1e", range]);
  const commits = log
    .split("\x1e")
    .map((r) => r.trim())
    .filter(Boolean)
    .map((r) => {
      const [sha = "", subject = "", body = ""] = r.split("\x1f");
      return {
        sha,
        subject,
        trailers:
          body.includes(`Play-Objective: ${objectiveId}`) && /^DAVE-Objective: \S+/m.test(body),
      };
    })
    .reverse();
  const names = await playGit(worktree, ["diff", "--name-only", "--no-renames", base, head]);
  const changedFiles = names
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean)
    .sort();
  const diffStat = (await playGit(worktree, ["diff", "--shortstat", base, head])).trim();
  return { baseCommit: base, headCommit: head, commits, changedFiles, diffStat };
}

/**
 * The evidence the ledger keeps: observed git facts plus the coder's claims.
 * Every criterion the job covers appears, `unknown` when the coder didn't
 * claim it; claims about other criteria are dropped. Coder-reported checks
 * are `observed: false`.
 */
export function mergeEvidence(input: {
  observed: ObservedEvidence;
  claimed: ClaimedEvidence | null;
  criteria: readonly string[];
  /** Checks the runtime ran itself (observed). */
  observedChecks?: PlayJobEvidence["checks"];
  secrets?: readonly string[];
}): PlayJobEvidence {
  const secrets = input.secrets ?? [];
  const { observed, claimed } = input;
  const byId = new Map((claimed?.criteria ?? []).map((c) => [c.id, c]));
  return {
    baseCommit: observed.baseCommit,
    headCommit: observed.headCommit,
    commits: observed.commits.slice(0, 200).map((c) => ({
      sha: c.sha,
      subject: sanitizeText(c.subject, secrets, 300),
      trailers: c.trailers,
    })),
    changedFiles: observed.changedFiles.slice(0, FILES_MAX),
    diffStat: observed.diffStat,
    checks: [
      ...(input.observedChecks ?? []),
      ...(claimed?.checks ?? []).slice(0, LIST_MAX).map((c) => ({
        name: sanitizeText(c.name, secrets, 200),
        ...(c.command ? { command: sanitizeText(c.command, secrets, 500) } : {}),
        exitCode: c.exitCode,
        observed: false,
      })),
    ],
    criteria: input.criteria.map((id) => {
      const c = byId.get(id);
      return {
        id,
        status: c?.status ?? "unknown",
        note: c ? sanitizeText(c.note, secrets, 1000) : "",
      };
    }),
    risks: sanitizeList(claimed?.risks ?? [], secrets),
    blockers: [
      ...sanitizeList(claimed?.blockers ?? [], secrets),
      ...((claimed?.checks.length ?? 0) > LIST_MAX ? ["Check report exceeds evidence limit"] : []),
      ...(byId.size !== (claimed?.criteria.length ?? 0) ? ["Duplicate criterion results"] : []),
    ],
    decisionsNeeded: sanitizeList(claimed?.decisionsNeeded ?? [], secrets),
    summary: sanitizeText(claimed?.summary ?? "", secrets),
    artifacts: [...(claimed?.artifacts ?? [])].slice(0, LIST_MAX),
    reported: claimed !== null,
  };
}

export function evidenceFile(playDir: string, objectiveId: string): string {
  return path.join(playDir, "evidence", `${objectiveId}.json`);
}

/** Write `<playDir>/evidence/<objectiveId>.json` atomically (0644), exactly the ledger's export. */
export async function writeEvidenceFile(
  ledger: PlayLedger,
  objectiveId: string,
): Promise<PlayEvidenceExport | null> {
  const doc = ledger.evidenceExport(objectiveId);
  if (!doc) return null;
  const file = evidenceFile(ledger.playDir, objectiveId);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    await fs.writeFile(tmp, `${JSON.stringify(doc, null, 2)}\n`, { mode: 0o644 });
    await fs.chmod(tmp, 0o644).catch(() => {});
    await fs.rename(tmp, file);
  } catch (error) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw error;
  }
  return doc;
}
