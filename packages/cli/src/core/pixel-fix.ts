import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import chalk from "chalk";
import {
  pixelErrorUrl,
  pixelProjectBackend,
  pixelProjectHeaders,
  readPixelProjects,
  type PixelProject,
  type PixelProjectOptions,
} from "./pixel-projects.js";
import { PIXEL_FIX_SYSTEM_PROMPT } from "./pixel-fix-agent.js";
import { tryResolveStack } from "./source-maps.js";

interface StackFrame {
  file: string;
  line: number;
  col: number;
  fn: string;
  in_app: boolean;
}

interface CodeContext {
  file: string;
  error_line: number;
  lines: string[];
}

export interface ErrorRow {
  id: string;
  project_id: string;
  fingerprint: string;
  status: string;
  type: string | null;
  message: string | null;
  stack: string | null;
  code_context: string | null;
  runtime: string | null;
  occurrences: number;
  recurrence_count: number;
  branch: string | null;
}

export type SpawnFn = (
  command: string,
  args: readonly string[],
  options: SpawnOptions,
) => ChildProcess;

export interface FixOptions extends PrepareOptions {
  spawnFn?: SpawnFn;
  ezcoderBin?: string;
  inheritStdio?: boolean;
  maxTurns?: number;
}

export interface FixResult {
  errorId: string;
  projectName: string;
  branch: string;
  outcome: "awaiting_review" | "failed";
  reason: string;
}

export async function fixError(errorId: string, opts: FixOptions = {}): Promise<FixResult> {
  const fetchFn = opts.fetchFn ?? fetch;

  const { error, project, secret, ingestUrl } = await resolveErrorOwner(errorId, opts);

  const branch = `fix/pixel-${error.id}`;
  await patchError(fetchFn, ingestUrl, error.id, { status: "in_progress", branch }, secret);

  const exitCode = await runAgent({
    cwd: project.path,
    prompt: buildAgentPrompt(error, branch, project.path),
    systemPrompt: PIXEL_FIX_SYSTEM_PROMPT,
    spawnFn: opts.spawnFn ?? spawn,
    ezcoderBin: opts.ezcoderBin ?? "ezcoder",
    inheritStdio: opts.inheritStdio ?? true,
    maxTurns: opts.maxTurns ?? 60,
  });

  const observed = await observeOutcome(project.path, branch, opts.spawnFn ?? spawn);

  let outcome: "awaiting_review" | "failed";
  let reason: string;
  if (exitCode !== 0) {
    outcome = "failed";
    reason = `Agent exited with code ${exitCode}`;
  } else if (!observed.branchExists) {
    outcome = "failed";
    reason = `Branch ${branch} was not created`;
  } else if (!observed.hasCommits) {
    outcome = "failed";
    reason = `Branch ${branch} has no new commits`;
  } else {
    outcome = "awaiting_review";
    reason = `Branch ${branch} created with ${observed.commitCount} commit(s) — ready for review`;
  }

  await patchError(fetchFn, ingestUrl, error.id, { status: outcome, branch }, secret);

  return { errorId: error.id, projectName: project.name, branch, outcome, reason };
}

export interface QueueOptions extends FixOptions {
  onProgress?: (msg: string) => void;
}

export async function runQueue(opts: QueueOptions = {}): Promise<{
  fixed: number;
  failed: number;
  total: number;
  projectsChecked: number;
  projectsTotal: number;
}> {
  const fetchFn = opts.fetchFn ?? fetch;
  const log = opts.onProgress ?? ((msg: string) => console.log(msg));
  const projects = Object.entries(readPixelProjects(opts.homeDir));
  let projectsChecked = 0;
  const projectsTotal = projects.length;

  if (projectsTotal === 0) {
    log(chalk.dim("No projects registered. Run `ezcoder pixel install` first."));
    return { fixed: 0, failed: 0, total: 0, projectsChecked, projectsTotal };
  }

  const queue: Array<{ projectId: string; projectName: string; errorId: string }> = [];
  for (const [projectId, project] of projects) {
    try {
      if (!project?.secret) throw new Error("missing project management access");
      const ingestUrl = pixelProjectBackend(project, opts.ingestUrl);
      const res = await fetchFn(
        `${ingestUrl}/api/projects/${encodeURIComponent(projectId)}/errors?status=open`,
        {
          headers: pixelProjectHeaders(project.secret),
          redirect: "error",
        },
      );
      if (!res.ok) throw new Error(`failed to fetch (${res.status})`);
      const body = (await res.json()) as { errors: Array<{ id: string }> };
      if (!Array.isArray(body.errors)) throw new Error("invalid error list from backend");
      projectsChecked++;
      for (const e of body.errors)
        queue.push({ projectId, projectName: project.name, errorId: e.id });
    } catch (err) {
      log(
        chalk.yellow(
          `⚠ ${project?.name ?? projectId}: ${err instanceof Error ? err.message : String(err)}`,
        ),
      );
    }
  }

  if (projectsChecked !== projectsTotal) {
    log(
      chalk.yellow(
        `${projectsChecked} of ${projectsTotal} projects checked; status unknown for the rest.`,
      ),
    );
  }
  if (queue.length === 0) {
    if (projectsChecked === projectsTotal)
      log(chalk.hex("#4ade80")("No open errors. Queue is clean."));
    return { fixed: 0, failed: 0, total: 0, projectsChecked, projectsTotal };
  }

  log(chalk.bold(`Fixing ${queue.length} ${queue.length === 1 ? "error" : "errors"}...`));
  log("");

  let fixed = 0;
  let failed = 0;
  for (const item of queue) {
    log(chalk.hex("#a78bfa").bold(`▸ ${item.projectName}`) + chalk.dim(`  ${item.errorId}`));
    try {
      const result = await fixError(item.errorId, { ...opts, projectId: item.projectId });
      if (result.outcome === "awaiting_review") {
        log(chalk.hex("#4ade80")(`  ✓ ${result.reason}`));
        fixed++;
      } else {
        log(chalk.hex("#ef4444")(`  ✗ ${result.reason}`));
        failed++;
      }
    } catch (err) {
      log(chalk.hex("#ef4444")(`  ✗ ${err instanceof Error ? err.message : String(err)}`));
      failed++;
    }
    log("");
  }

  return { fixed, failed, total: queue.length, projectsChecked, projectsTotal };
}

/**
 * In-Ink fix flow: prepares the fix (fetch, mark in_progress, build prompt) so
 * the caller can hand the prompt to its existing agent loop. Pair with
 * `finalizePixelFix` after the agent run completes.
 */
export interface PreparedPixelFix {
  errorId: string;
  projectId: string;
  ingestUrl: string;
  projectName: string;
  projectPath: string;
  branch: string;
  prompt: string;
}

export interface PrepareOptions extends PixelProjectOptions {
  projectId?: string;
}

export async function preparePixelFix(
  errorId: string,
  opts: PrepareOptions = {},
): Promise<PreparedPixelFix> {
  const fetchFn = opts.fetchFn ?? fetch;

  const { error, project, secret, ingestUrl } = await resolveErrorOwner(errorId, opts);
  const branch = `fix/pixel-${error.id}`;

  await patchError(fetchFn, ingestUrl, error.id, { status: "in_progress", branch }, secret);

  return {
    errorId: error.id,
    projectId: error.project_id,
    ingestUrl,
    projectName: project.name,
    projectPath: project.path,
    branch,
    prompt: buildAgentPrompt(error, branch, project.path),
  };
}

export interface FinalizeOptions extends PrepareOptions {
  spawnFn?: SpawnFn;
  agentExitedCleanly?: boolean;
}

export async function finalizePixelFix(
  prep: PreparedPixelFix,
  opts: FinalizeOptions = {},
): Promise<{ outcome: "awaiting_review" | "failed"; reason: string }> {
  const fetchFn = opts.fetchFn ?? fetch;
  const observed = await observeOutcome(prep.projectPath, prep.branch, opts.spawnFn ?? spawn);

  let outcome: "awaiting_review" | "failed";
  let reason: string;
  if (opts.agentExitedCleanly === false) {
    outcome = "failed";
    reason = "Agent did not finish cleanly";
  } else if (!observed.branchExists) {
    outcome = "failed";
    reason = `Branch ${prep.branch} was not created`;
  } else if (!observed.hasCommits) {
    outcome = "failed";
    reason = `Branch ${prep.branch} has no new commits`;
  } else {
    outcome = "awaiting_review";
    reason = `Branch ${prep.branch} created with ${observed.commitCount} commit(s) — ready for review`;
  }

  const projects = readPixelProjects(opts.homeDir);
  const project = Object.hasOwn(projects, prep.projectId) ? projects[prep.projectId] : undefined;
  if (!project?.secret) throw new Error("The Pixel project's management access is missing");
  const ingestUrl = pixelProjectBackend(project, opts.ingestUrl);
  if (ingestUrl !== prep.ingestUrl)
    throw new Error("The Pixel project's backend changed during the fix");
  const secret = project.secret;
  await patchError(
    fetchFn,
    ingestUrl,
    prep.errorId,
    { status: outcome, branch: prep.branch },
    secret,
  );
  return { outcome, reason };
}

export function buildAgentPrompt(error: ErrorRow, branch: string, projectDir?: string): string {
  let stack = parseStackJson(error.stack);
  // For browser stacks (URLs in the file field), try to resolve via local
  // source maps before showing the agent. Resolved frames point at the
  // user's TS/JS source — much more actionable than `app.min.js:1:48201`.
  if (projectDir && stack.length > 0 && looksLikeMinifiedBrowserStack(stack)) {
    stack = tryResolveStack(stack, projectDir);
  }
  const ctx = parseCodeContext(error.code_context);

  const lines: string[] = [];
  lines.push("An error has been identified in this project. Investigate and fix it.");
  lines.push("");
  lines.push(`Error: ${error.type ?? "Error"} — ${error.message ?? "(no message)"}`);

  const topInApp = stack.find((f) => f.in_app) ?? stack[0];
  if (topInApp) lines.push(`Location: ${topInApp.file}:${topInApp.line}`);

  if (ctx && ctx.lines.length > 0) {
    lines.push("");
    lines.push("Code at site:");
    const startLine = ctx.error_line - Math.floor((ctx.lines.length - 1) / 2);
    ctx.lines.forEach((line, i) => {
      const lineNum = startLine + i;
      const marker = lineNum === ctx.error_line ? ">" : " ";
      lines.push(`  ${marker}${String(lineNum).padStart(4)} | ${line}`);
    });
  }

  if (stack.length > 0) {
    lines.push("");
    lines.push("Stack:");
    for (const f of stack.slice(0, 10)) {
      const lib = f.in_app ? "" : "  (lib)";
      lines.push(`  ${f.fn || "<anon>"}  ${f.file}:${f.line}${lib}`);
    }
  }

  if (error.runtime) lines.push(`\nRuntime: ${error.runtime}`);
  lines.push(`Occurrences: ${error.occurrences}`);
  if (error.recurrence_count > 0) {
    lines.push("");
    lines.push(
      `Recurrence: this is the ${ordinal(error.recurrence_count)} time this fingerprint has appeared after a previous fix was merged. The earlier fix did not hold — investigate why.`,
    );
  }

  lines.push("");
  lines.push("When done:");
  lines.push(`  1. Create branch: ${branch}`);
  lines.push("  2. Commit the fix on that branch");
  lines.push("  3. Run the project's quality checks (only commit if they pass)");
  lines.push("");
  lines.push("Do not merge. Do not push. Do not switch back to main.");

  return lines.join("\n");
}

/** Resolve a bare ID across registered projects, or use the known owner from a list result. */
async function resolveErrorOwner(
  errorId: string,
  opts: PrepareOptions,
): Promise<{ error: ErrorRow; project: PixelProject; secret: string; ingestUrl: string }> {
  const projects = readPixelProjects(opts.homeDir);
  const fetchFn = opts.fetchFn ?? fetch;
  const ids = Object.keys(projects).filter((id) => !opts.projectId || id === opts.projectId);
  if (!ids.length && !Object.keys(projects).length) {
    throw new Error("No projects mapping — run `ezcoder pixel install` in the project first.");
  }
  const failures: string[] = [];
  const owners: Array<{
    error: ErrorRow;
    project: PixelProject;
    secret: string;
    ingestUrl: string;
  }> = [];
  for (const id of ids) {
    const project = projects[id];
    const secret = project?.secret;
    try {
      if (!secret) throw new Error("missing project management access");
      const ingestUrl = pixelProjectBackend(project, opts.ingestUrl);
      const res = await fetchFn(pixelErrorUrl(ingestUrl, errorId), {
        headers: pixelProjectHeaders(secret),
        redirect: "error",
      });
      if ([403, 404].includes(res.status)) continue;
      if (!res.ok) throw new Error(`failed to fetch (${res.status})`);
      const error = (await res.json()) as ErrorRow;
      if (error.project_id !== id || error.id !== errorId)
        throw new Error("backend returned a different error or project");
      owners.push({ error, project, secret, ingestUrl });
    } catch (err) {
      failures.push(`${project?.name ?? id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (owners.length > 1)
    throw new Error(
      "The error ID matches multiple projects; select it from the Pixel overlay instead.",
    );
  if (owners[0]) return owners[0];
  const suffix = failures.length ? ` Could not check: ${failures.join("; ")}.` : "";
  const hint = ids.some((id) => projects[id]?.secret)
    ? ""
    : " No managed projects matched; re-run `ezcoder pixel install` to refresh access.";
  throw new Error(`Error ${errorId} was not found in any registered project.${suffix}${hint}`);
}

async function patchError(
  fetchFn: typeof fetch,
  ingestUrl: string,
  errorId: string,
  body: { status: string; branch?: string },
  secret: string,
): Promise<void> {
  const res = await fetchFn(pixelErrorUrl(ingestUrl, errorId), {
    method: "PATCH",
    redirect: "error",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${secret}`,
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`PATCH /api/errors/${errorId} failed: ${res.status}`);
}

interface AgentRunOptions {
  cwd: string;
  prompt: string;
  systemPrompt: string;
  spawnFn: SpawnFn;
  ezcoderBin: string;
  inheritStdio: boolean;
  maxTurns: number;
}

async function runAgent(opts: AgentRunOptions): Promise<number> {
  return new Promise((resolve, reject) => {
    const args = [
      "--json",
      "--max-turns",
      String(opts.maxTurns),
      "--system-prompt",
      opts.systemPrompt,
      opts.prompt,
    ];
    const child = opts.spawnFn(opts.ezcoderBin, args, {
      cwd: opts.cwd,
      stdio: opts.inheritStdio ? "inherit" : ["ignore", "pipe", "pipe"],
    });
    child.on("error", reject);
    child.on("exit", (code) => resolve(code ?? 1));
  });
}

interface ObservedOutcome {
  branchExists: boolean;
  hasCommits: boolean;
  commitCount: number;
}

async function observeOutcome(
  cwd: string,
  branch: string,
  spawnFn: SpawnFn,
): Promise<ObservedOutcome> {
  const exists = await runGit(cwd, ["show-ref", "--verify", `refs/heads/${branch}`], spawnFn);
  if (exists.code !== 0) return { branchExists: false, hasCommits: false, commitCount: 0 };

  let baseBranch: string | null = null;
  for (const candidate of ["main", "master"]) {
    const r = await runGit(cwd, ["show-ref", "--verify", `refs/heads/${candidate}`], spawnFn);
    if (r.code === 0) {
      baseBranch = candidate;
      break;
    }
  }
  if (!baseBranch) return { branchExists: true, hasCommits: false, commitCount: 0 };

  const ahead = await runGit(cwd, ["rev-list", "--count", `${baseBranch}..${branch}`], spawnFn);
  const count = ahead.code === 0 ? parseInt(ahead.stdout.trim(), 10) || 0 : 0;
  return { branchExists: true, hasCommits: count > 0, commitCount: count };
}

interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

function runGit(cwd: string, args: string[], spawnFn: SpawnFn): Promise<GitResult> {
  return new Promise((resolve) => {
    const child = spawnFn("git", args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (b: Buffer) => (stdout += b.toString()));
    child.stderr?.on("data", (b: Buffer) => (stderr += b.toString()));
    child.on("error", () => resolve({ code: 1, stdout, stderr }));
    child.on("exit", (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

function looksLikeMinifiedBrowserStack(stack: StackFrame[]): boolean {
  // Heuristic: any frame whose file is an http(s) URL = browser stack.
  // We try map resolution for these. Native Node paths don't need it.
  return stack.some((f) => /^https?:\/\//.test(f.file));
}

function parseStackJson(raw: string | null): StackFrame[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) return parsed as StackFrame[];
  } catch {
    // ignore
  }
  return [];
}

function parseCodeContext(raw: string | null): CodeContext | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as CodeContext;
  } catch {
    return null;
  }
}

function ordinal(n: number): string {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] ?? s[v] ?? s[0]}`;
}
