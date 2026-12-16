import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { createWriteStream, existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { Provider } from "@prestyj/ai";
import { killProcessTree } from "../utils/process.js";
import { log } from "./logger.js";
import type { GoalWorkerFleetOptions } from "./goal-remote-worker.js";
import {
  appendGoalEvidence,
  projectDir,
  updateGoalTask,
  upsertGoalRun,
  getGoalRun,
  type GoalRun,
} from "./goal-store.js";

const DEFAULT_GOAL_WORKER_MAX_TURNS = 12;
/** Long goal work is normal; a stalled worker is caught by its own idle checks. */
export const DEFAULT_GOAL_WORKER_TIMEOUT_MS = 6 * 60 * 60 * 1000;
const MAX_SUMMARY_CHARS = 4000;

export interface GoalWorkerRecord {
  id: string;
  pid: number;
  goalRunId: string;
  goalTaskId: string;
  cwd: string;
  provider: Provider;
  model: string;
  startedAt: string;
  logFile: string;
  status: "running" | "done" | "failed" | "stopped";
  exitCode: number | null;
  currentActivity?: string;
  /**
   * Where the worker runs (D4): absent = this machine; otherwise the requested
   * machine ("auto" until a node is picked) and then the node's name.
   */
  machine?: string;
  /** Patch saved in the goal folder when its edits could not be applied (GL3). */
  keptPatch?: string;
}

export interface GoalWorkerToolUse {
  name: string;
  ok: boolean;
}

export interface GoalWorkerCompletion {
  worker: GoalWorkerRecord;
  summary: string;
  status: "done" | "failed";
  exitCode: number;
  toolsUsed: GoalWorkerToolUse[];
  reason?: "exit" | "spawn_error" | "timeout";
}

export type GoalWorkerCompletionListener = (completion: GoalWorkerCompletion) => void;

interface GoalWorkerCompletionSubscription {
  projectPath?: string;
  listener: GoalWorkerCompletionListener;
}

export interface GoalWorkerContext {
  cwd: string;
  goalRunId: string;
  goalTaskId: string;
  taskTitle?: string;
}

export interface StartGoalWorkerOptions extends GoalWorkerContext {
  provider: Provider;
  model: string;
  prompt: string;
  systemPrompt?: string;
  parentCacheKey?: string;
  maxTurns?: number;
  timeoutMs?: number;
  onComplete?: (completion: GoalWorkerCompletion) => void;
  /** Run on a fleet node ("auto" or a paired node name) as a remote agent (GL1). Absent = locally. */
  machine?: string;
  /** Fleet test seams (nodes file, factories). */
  fleet?: GoalWorkerFleetOptions;
}

const workers = new Map<string, GoalWorkerRecord>();
const children = new Map<string, ChildProcess>();
/** Stop handles of remote workers (they have no local child process). */
const remoteStops = new Map<string, () => Promise<void>>();
const completionSubscriptions = new Set<GoalWorkerCompletionSubscription>();
const pendingCompletions: GoalWorkerCompletion[] = [];
const MAX_PENDING_COMPLETIONS = 100;

function getCliPath(): string {
  return process.argv[1] ?? "";
}

export function buildGoalWorkerSystemPrompt(context: GoalWorkerContext): string {
  const title = context.taskTitle ? ` (${context.taskTitle})` : "";
  return (
    "You are a disposable Goal worker running inside the same project as the main EZ Coder session. " +
    `Goal context: cwd=${context.cwd}; run_id=${context.goalRunId}; task_id=${context.goalTaskId}${title}. ` +
    "Follow only the assigned Goal task prompt, which is passed as this worker's user message. Keep changes focused, use local/free tools, source_path/docs and — only when the steroids tool is actually available — real-code research, and translate the requested outcome into observable proof: ask what would prove this goal actually worked end-to-end, then create the simplest reliable local/free proof path for the domain. " +
    "create needed scripts/fixtures/harnesses and use tests, local CLIs, dev servers, browser/simulator/device screenshots, video/frame inspection, logs, generated assets, protocol traces, database assertions, API probes, contract tests, performance measurements, source/docs comparison, or other artifacts as appropriate; for mobile/UI, prefer local simulator/browser evidence such as iOS Simulator screenshots when available before requiring a physical phone. " +
    "Run requested verification and update durable Goal state with the goals tool using command/file evidence, screenshot/log evidence, not narrative or human visual inspection. Worker-started background processes, including dev servers, are worker-owned and are cleaned up when this worker CLI exits; if a later worker/verifier needs a persistent server, record instructions or metadata for the orchestrator to start/provide the localhost URL instead of relying on your background process. " +
    `Record evidence and task status with goals({ action: "evidence" | "task", run_id: "${context.goalRunId}", task_id: "${context.goalTaskId}", ... }) for goal ${context.goalRunId}, task ${context.goalTaskId}. ` +
    "Do not mark the whole goal complete; only the orchestrator/verifier can complete it."
  );
}

function appendSummary(summary: string, text: string): string {
  const next = summary + text;
  return next.length > MAX_SUMMARY_CHARS ? next.slice(next.length - MAX_SUMMARY_CHARS) : next;
}

function completionMatchesProject(
  completion: GoalWorkerCompletion,
  projectPath: string | undefined,
): boolean {
  return projectPath === undefined || completion.worker.cwd === projectPath;
}

function emitGoalWorkerCompletion(completion: GoalWorkerCompletion): void {
  let delivered = false;
  for (const subscription of completionSubscriptions) {
    if (!completionMatchesProject(completion, subscription.projectPath)) continue;
    delivered = true;
    try {
      subscription.listener(completion);
    } catch (err) {
      log("ERROR", "goal-worker", err instanceof Error ? err.message : String(err));
    }
  }
  if (delivered) return;

  pendingCompletions.push(completion);
  if (pendingCompletions.length > MAX_PENDING_COMPLETIONS) {
    pendingCompletions.splice(0, pendingCompletions.length - MAX_PENDING_COMPLETIONS);
  }
}

export function subscribeGoalWorkerCompletions(
  listener: GoalWorkerCompletionListener,
  projectPath?: string,
): () => void {
  const subscription: GoalWorkerCompletionSubscription = { listener, projectPath };
  completionSubscriptions.add(subscription);

  for (let index = 0; index < pendingCompletions.length;) {
    const completion = pendingCompletions[index]!;
    if (!completionMatchesProject(completion, projectPath)) {
      index += 1;
      continue;
    }
    pendingCompletions.splice(index, 1);
    try {
      listener(completion);
    } catch (err) {
      log("ERROR", "goal-worker", err instanceof Error ? err.message : String(err));
    }
  }

  return () => {
    completionSubscriptions.delete(subscription);
  };
}

function formatActivity(name: string, args: Record<string, unknown>): string {
  const firstString = Object.values(args).find((value) => typeof value === "string") as
    string | undefined;
  return firstString ? `${name}: ${firstString.slice(0, 80)}` : name;
}

async function setRunWorker(
  cwd: string,
  runId: string,
  workerId: string | undefined,
  /** Only clear when the run's active worker is this one (parallel remote workers). */
  clearOnlyIf?: string,
): Promise<void> {
  const run = await getGoalRun(cwd, runId);
  if (!run) return;
  if (!workerId && clearOnlyIf && run.activeWorkerId && run.activeWorkerId !== clearOnlyIf) return;
  const patch: GoalRun = workerId
    ? { ...run, activeWorkerId: workerId, status: "running" }
    : {
        ...run,
        activeWorkerId: undefined,
        status: run.status === "running" ? "ready" : run.status,
      };
  await upsertGoalRun(cwd, patch);
}

export async function startGoalWorker(options: StartGoalWorkerOptions): Promise<GoalWorkerRecord> {
  const machine = options.machine?.trim();
  if (machine) return startRemoteGoalWorkerRecord({ ...options, machine });
  const cliPath = getCliPath();
  if (!cliPath) throw new Error("Cannot start Goal worker: CLI path is unavailable.");

  const existing = listGoalWorkers(options.cwd).find(
    (worker) => worker.goalRunId === options.goalRunId && worker.status === "running",
  );
  if (existing) return existing;

  const workerId = randomUUID().slice(0, 8);
  const workerDir = join(projectDir(options.cwd), "workers");
  await mkdir(workerDir, { recursive: true });
  const logFile = join(workerDir, `${workerId}.ndjson`);
  const logStream = createWriteStream(logFile, { flags: "a" });

  const cliArgs = [
    "--json",
    "--provider",
    options.provider,
    "--model",
    options.model,
    "--max-turns",
    String(options.maxTurns ?? DEFAULT_GOAL_WORKER_MAX_TURNS),
    "--system-prompt",
    options.systemPrompt ??
      buildGoalWorkerSystemPrompt({
        cwd: options.cwd,
        goalRunId: options.goalRunId,
        goalTaskId: options.goalTaskId,
        ...(options.taskTitle ? { taskTitle: options.taskTitle } : {}),
      }),
  ];
  if (options.parentCacheKey) {
    cliArgs.push("--prompt-cache-key", `${options.parentCacheKey}:goal`);
  }
  cliArgs.push(options.prompt);

  const child = spawn(process.execPath, [cliPath, ...cliArgs], {
    cwd: options.cwd,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env },
  });

  const record: GoalWorkerRecord = {
    id: workerId,
    pid: child.pid ?? 0,
    goalRunId: options.goalRunId,
    goalTaskId: options.goalTaskId,
    cwd: options.cwd,
    provider: options.provider,
    model: options.model,
    startedAt: new Date().toISOString(),
    logFile,
    status: "running",
    exitCode: null,
  };
  workers.set(workerId, record);
  children.set(workerId, child);

  await updateGoalTask(options.cwd, options.goalRunId, options.goalTaskId, {
    status: "running",
    workerId,
  });
  await setRunWorker(options.cwd, options.goalRunId, workerId);

  let summary = "";
  let stderr = "";
  let timedOut = false;
  let timeout: NodeJS.Timeout | undefined;
  const activeTools = new Map<string, string>();
  const toolsUsed: GoalWorkerToolUse[] = [];

  const rl = createInterface({ input: child.stdout! });
  rl.on("line", (line) => {
    logStream.write(line + "\n");
    try {
      const event = JSON.parse(line) as { type?: string } & Record<string, unknown>;
      if (event.type === "text_delta" && typeof event.text === "string") {
        summary = appendSummary(summary, event.text);
      } else if (event.type === "tool_call_start") {
        const name = typeof event.name === "string" ? event.name : "tool";
        const toolCallId = typeof event.toolCallId === "string" ? event.toolCallId : randomUUID();
        activeTools.set(toolCallId, name);
        const args =
          typeof event.args === "object" && event.args !== null
            ? (event.args as Record<string, unknown>)
            : {};
        record.currentActivity = formatActivity(name, args);
        void appendGoalEvidence(options.cwd, options.goalRunId, {
          kind: "log",
          label: `Worker ${workerId} tool start`,
          content: record.currentActivity,
          path: logFile,
        });
      } else if (event.type === "tool_call_end") {
        const toolCallId = typeof event.toolCallId === "string" ? event.toolCallId : "";
        const name = activeTools.get(toolCallId);
        activeTools.delete(toolCallId);
        if (name) toolsUsed.push({ name, ok: event.isError !== true });
      } else if (event.type === "agent_done") {
        summary = appendSummary(summary, "\n[agent_done]");
      } else if (event.type === "error") {
        const message = typeof event.message === "string" ? event.message : "Worker error";
        summary = appendSummary(summary, `\n[error] ${message}`);
      }
    } catch {
      summary = appendSummary(summary, line + "\n");
    }
  });

  child.stderr?.on("data", (chunk: Buffer) => {
    const text = chunk.toString("utf-8");
    stderr = appendSummary(stderr, text);
    logStream.write(JSON.stringify({ type: "stderr", text }) + "\n");
  });

  const timeoutMs = options.timeoutMs ?? DEFAULT_GOAL_WORKER_TIMEOUT_MS;
  if (timeoutMs > 0) {
    timeout = setTimeout(() => {
      timedOut = true;
      record.status = "failed";
      if (child.pid) killProcessTree(child.pid);
      child.kill("SIGTERM");
    }, timeoutMs);
    timeout.unref?.();
  }

  child.on("close", (code) => {
    void (async () => {
      if (timeout) clearTimeout(timeout);
      rl.close();
      logStream.end();
      children.delete(workerId);
      record.exitCode = timedOut ? 124 : code;
      if (record.status === "stopped") {
        log("INFO", "goal-worker", `Worker ${workerId} stopped`, {
          code: String(code ?? 1),
          goalRunId: options.goalRunId,
          goalTaskId: options.goalTaskId,
        });
        return;
      }
      const hasDurableProofTool = toolsUsed.some(
        (tool) => tool.ok && ["goals", "bash", "write", "edit"].includes(tool.name),
      );
      const emptySuccessfulExit =
        code === 0 && !summary.trim() && !stderr.trim() && !hasDurableProofTool;
      record.status = !timedOut && code === 0 && !emptySuccessfulExit ? "done" : "failed";
      const finalSummary = timedOut
        ? `Worker timed out after ${timeoutMs}ms and its process tree was terminated.`
        : emptySuccessfulExit
          ? "Worker exited 0 without durable proof evidence or summary; coordinator validation required."
          : summary.trim() ||
            stderr.trim() ||
            (code === 0 ? "Worker completed." : "Worker failed.");
      const finalCode = timedOut ? 124 : (code ?? (record.status === "done" ? 0 : 1));
      await updateGoalTask(options.cwd, options.goalRunId, options.goalTaskId, {
        status: record.status,
        workerId,
        lastSummary: finalSummary,
      });
      await appendGoalEvidence(options.cwd, options.goalRunId, {
        kind: "log",
        label: timedOut ? `Worker ${workerId} timeout` : `Worker ${workerId} ${record.status}`,
        content: finalSummary,
        path: logFile,
      });
      await setRunWorker(options.cwd, options.goalRunId, undefined);
      const completion: GoalWorkerCompletion = {
        worker: { ...record },
        summary: finalSummary,
        status: record.status,
        exitCode: finalCode,
        toolsUsed: [...toolsUsed],
        reason: timedOut ? "timeout" : "exit",
      };
      options.onComplete?.(completion);
      emitGoalWorkerCompletion(completion);
      log("INFO", "goal-worker", `Worker ${workerId} exited`, {
        code: String(code ?? 1),
        goalRunId: options.goalRunId,
        goalTaskId: options.goalTaskId,
      });
    })().catch((err: unknown) => {
      log("ERROR", "goal-worker", err instanceof Error ? err.message : String(err));
    });
  });

  child.on("error", (err) => {
    void (async () => {
      logStream.end();
      children.delete(workerId);
      record.exitCode = 1;
      record.status = "failed";
      const finalSummary = `Failed to spawn Goal worker: ${err.message}`;
      await updateGoalTask(options.cwd, options.goalRunId, options.goalTaskId, {
        status: "failed",
        workerId,
        lastSummary: finalSummary,
      });
      await appendGoalEvidence(options.cwd, options.goalRunId, {
        kind: "log",
        label: `Worker ${workerId} spawn failed`,
        content: err.message,
        path: logFile,
      });
      await setRunWorker(options.cwd, options.goalRunId, undefined);
      const completion: GoalWorkerCompletion = {
        worker: { ...record },
        summary: finalSummary,
        status: "failed",
        exitCode: 1,
        toolsUsed: [...toolsUsed],
        reason: "spawn_error",
      };
      options.onComplete?.(completion);
      emitGoalWorkerCompletion(completion);
    })().catch((error: unknown) => {
      log("ERROR", "goal-worker", error instanceof Error ? error.message : String(error));
    });
  });

  log("INFO", "goal-worker", `Worker ${workerId} started`, {
    pid: String(record.pid),
    goalRunId: options.goalRunId,
    goalTaskId: options.goalTaskId,
  });
  return record;
}

/** Remote Goal workers of one run that are running now (for the per-goal cap). */
function runningRemoteWorkers(cwd: string, runId: string): GoalWorkerRecord[] {
  return listGoalWorkers(cwd).filter(
    (worker) => worker.goalRunId === runId && worker.machine && worker.status === "running",
  );
}

/**
 * GL1: the task runs as a remote agent on a node. Several may run at once for
 * one goal (one per task), bounded by free node slots and the goal's
 * optional maxRemoteWorkers cap.
 */
async function startRemoteGoalWorkerRecord(
  options: StartGoalWorkerOptions & { machine: string },
): Promise<GoalWorkerRecord> {
  const existing = listGoalWorkers(options.cwd).find(
    (worker) =>
      worker.goalRunId === options.goalRunId &&
      worker.goalTaskId === options.goalTaskId &&
      worker.status === "running",
  );
  if (existing) return existing;
  const run = await getGoalRun(options.cwd, options.goalRunId);
  const cap = run?.maxRemoteWorkers;
  if (cap !== undefined && runningRemoteWorkers(options.cwd, options.goalRunId).length >= cap) {
    throw new Error(
      `Goal "${run?.title ?? options.goalRunId}" already has ${cap} worker(s) on fleet nodes (max_remote_workers=${cap}). Wait for one to finish or raise the cap.`,
    );
  }

  const workerId = randomUUID().slice(0, 8);
  const workerDir = join(projectDir(options.cwd), "workers");
  await mkdir(workerDir, { recursive: true });
  const logFile = join(workerDir, `${workerId}.ndjson`);
  const logStream = createWriteStream(logFile, { flags: "a" });
  const record: GoalWorkerRecord = {
    id: workerId,
    pid: 0,
    goalRunId: options.goalRunId,
    goalTaskId: options.goalTaskId,
    cwd: options.cwd,
    provider: options.provider,
    model: options.model,
    startedAt: new Date().toISOString(),
    logFile,
    status: "running",
    exitCode: null,
    machine: options.machine,
  };
  workers.set(workerId, record);
  await updateGoalTask(options.cwd, options.goalRunId, options.goalTaskId, {
    status: "running",
    workerId,
    machine: options.machine,
  });
  await setRunWorker(options.cwd, options.goalRunId, workerId);

  const systemPrompt =
    options.systemPrompt ??
    buildGoalWorkerSystemPrompt({
      cwd: options.cwd,
      goalRunId: options.goalRunId,
      goalTaskId: options.goalTaskId,
      ...(options.taskTitle ? { taskTitle: options.taskTitle } : {}),
    });
  const { startRemoteGoalWorker } = await import("./goal-remote-worker.js");
  const remote = startRemoteGoalWorker({
    workerId,
    cwd: options.cwd,
    goalRunId: options.goalRunId,
    goalTaskId: options.goalTaskId,
    machine: options.machine,
    provider: options.provider,
    model: options.model,
    brief: `${systemPrompt}\n\n${options.prompt}`,
    timeoutMs: options.timeoutMs ?? DEFAULT_GOAL_WORKER_TIMEOUT_MS,
    ...(options.fleet && { fleet: options.fleet }),
    onNode: (node) => {
      if (record.machine === node) return;
      record.machine = node;
      logStream.write(JSON.stringify({ type: "machine", node }) + "\n");
      void updateGoalTask(options.cwd, options.goalRunId, options.goalTaskId, {
        remoteNode: node,
      });
    },
    onActivity: (activity) => {
      record.currentActivity = activity;
    },
  });
  remoteStops.set(workerId, remote.stop);

  void remote.done
    .then(async (outcome) => {
      remoteStops.delete(workerId);
      logStream.write(JSON.stringify({ type: "outcome", ...outcome }) + "\n");
      logStream.end();
      if (outcome.node) record.machine = outcome.node;
      record.exitCode = outcome.exitCode;
      if (record.status === "stopped") return;
      record.status = outcome.status;
      if (outcome.keptPatch) record.keptPatch = outcome.keptPatch;
      await updateGoalTask(options.cwd, options.goalRunId, options.goalTaskId, {
        status: outcome.status,
        workerId,
        lastSummary: outcome.summary,
        ...(outcome.node && { remoteNode: outcome.node }),
        ...(outcome.keptPatch && { keptPatch: outcome.keptPatch }),
      });
      await appendGoalEvidence(options.cwd, options.goalRunId, {
        kind: "log",
        label: outcome.conflictFiles
          ? `Worker ${workerId} conflict`
          : `Worker ${workerId} ${outcome.status}`,
        content: outcome.summary,
        path: outcome.keptPatch ?? logFile,
      });
      await setRunWorker(options.cwd, options.goalRunId, undefined, workerId);
      const completion: GoalWorkerCompletion = {
        worker: { ...record },
        summary: outcome.summary,
        status: outcome.status,
        exitCode: outcome.exitCode,
        toolsUsed: [],
        reason: outcome.exitCode === 124 ? "timeout" : "exit",
      };
      options.onComplete?.(completion);
      emitGoalWorkerCompletion(completion);
    })
    .catch((err: unknown) => {
      log("ERROR", "goal-worker", err instanceof Error ? err.message : String(err));
    });

  log("INFO", "goal-worker", `Remote worker ${workerId} starting`, {
    machine: options.machine,
    goalRunId: options.goalRunId,
    goalTaskId: options.goalTaskId,
  });
  return record;
}

export function listGoalWorkers(projectPath?: string): GoalWorkerRecord[] {
  const records = [...workers.values()];
  return projectPath ? records.filter((record) => record.cwd === projectPath) : records;
}

export async function stopGoalWorker(workerId: string): Promise<string> {
  const record = workers.get(workerId);
  if (!record) return `No Goal worker with id "${workerId}".`;
  const child = children.get(workerId);
  const remoteStop = remoteStops.get(workerId);
  if ((!child && !remoteStop) || record.status !== "running") {
    return `Goal worker ${workerId} is not running.`;
  }

  record.status = "stopped";
  if (remoteStop) {
    // Its edits so far are synced, saved as a patch, or left on the node (R2).
    remoteStops.delete(workerId);
    await remoteStop().catch(() => undefined);
  } else if (child) {
    try {
      if (child.pid) killProcessTree(child.pid);
    } catch {
      child.kill("SIGTERM");
    }
    children.delete(workerId);
  }
  await updateGoalTask(record.cwd, record.goalRunId, record.goalTaskId, {
    status: "blocked",
    workerId,
    lastSummary: "Worker stopped by user.",
  });
  await appendGoalEvidence(record.cwd, record.goalRunId, {
    kind: "summary",
    label: `Worker ${workerId} stopped`,
    content: "Worker stopped by user.",
    path: record.logFile,
  });
  await setRunWorker(record.cwd, record.goalRunId, undefined);
  return `Goal worker ${workerId} stopped.`;
}

export function shutdownGoalWorkers(projectPath?: string): void {
  for (const record of listGoalWorkers(projectPath)) {
    const remoteStop = remoteStops.get(record.id);
    if (remoteStop) {
      remoteStops.delete(record.id);
      record.status = "stopped";
      void remoteStop().catch(() => undefined);
      continue;
    }
    const child = children.get(record.id);
    if (!child || !child.pid) continue;
    killProcessTree(child.pid);
    children.delete(record.id);
    record.status = "stopped";
  }
}

export function hasGoalWorkerLog(record: GoalWorkerRecord): boolean {
  return existsSync(record.logFile);
}
