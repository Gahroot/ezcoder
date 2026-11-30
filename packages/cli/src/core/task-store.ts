import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

export type TaskStatus = "pending" | "in-progress" | "done";

export interface TaskListItem {
  id: string;
  title: string;
  prompt: string;
  /** @deprecated Old field — migrated to title+prompt on load. */
  text?: string;
  details?: string;
  status: TaskStatus;
  result?: { outcome: "completed" | "unfinished" | "failed"; answer: string };
  createdAt: string;
}

export interface PendingTaskInfo {
  id: string;
  title: string;
  prompt: string;
}

const DEFAULT_TASKS_BASE = join(homedir(), ".ezcoder", "tasks", "projects");
const LEGACY_TASKS_BASE = join(homedir(), ".ezcoder-tasks", "projects");

function tasksBase(): string {
  return process.env.EZCODER_TASKS_BASE ?? DEFAULT_TASKS_BASE;
}

function legacyTasksBase(): string | null {
  if (process.env.EZCODER_TASKS_BASE) return null;
  return process.env.EZ_TASKS_BASE ?? LEGACY_TASKS_BASE;
}

export function taskProjectHash(cwd: string): string {
  return createHash("sha256").update(cwd).digest("hex").slice(0, 16);
}

export function taskProjectDir(cwd: string, base = tasksBase()): string {
  return join(base, taskProjectHash(cwd));
}

function tasksFilePath(cwd: string, base = tasksBase()): string {
  return join(taskProjectDir(cwd, base), "tasks.json");
}

function metaFilePath(cwd: string, base = tasksBase()): string {
  return join(taskProjectDir(cwd, base), "meta.json");
}

function normalizeTask(raw: Partial<TaskListItem>): TaskListItem | null {
  if (!raw.id || typeof raw.id !== "string") return null;
  const fallbackText = typeof raw.text === "string" ? raw.text : "Untitled task";
  const title = typeof raw.title === "string" && raw.title.trim() ? raw.title : fallbackText;
  const prompt = typeof raw.prompt === "string" && raw.prompt.trim() ? raw.prompt : title;
  const status: TaskStatus =
    raw.status === "done" || raw.status === "in-progress" || raw.status === "pending"
      ? raw.status
      : "pending";
  const createdAt =
    typeof raw.createdAt === "string" && raw.createdAt.trim()
      ? raw.createdAt
      : new Date(0).toISOString();

  return {
    id: raw.id,
    title,
    prompt,
    ...(raw.text ? { text: raw.text } : {}),
    ...(raw.details ? { details: raw.details } : {}),
    ...(raw.result &&
    ["completed", "unfinished", "failed"].includes(raw.result.outcome) &&
    typeof raw.result.answer === "string"
      ? { result: raw.result }
      : {}),
    status,
    createdAt,
  };
}

function parseTasks(data: string): TaskListItem[] {
  const raw = JSON.parse(data) as unknown;
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => normalizeTask(item as Partial<TaskListItem>))
    .filter((item): item is TaskListItem => item !== null);
}

async function readTasksFromBase(cwd: string, base: string): Promise<TaskListItem[] | null> {
  try {
    return parseTasks(await readFile(tasksFilePath(cwd, base), "utf-8"));
  } catch {
    return null;
  }
}

function readTasksFromBaseSync(cwd: string, base: string): TaskListItem[] | null {
  try {
    return parseTasks(readFileSync(tasksFilePath(cwd, base), "utf-8"));
  } catch {
    return null;
  }
}

async function writeTasksToBase(
  cwd: string,
  tasks: readonly TaskListItem[],
  base: string,
): Promise<void> {
  const dir = taskProjectDir(cwd, base);
  await mkdir(dir, { recursive: true });
  await writeFile(tasksFilePath(cwd, base), JSON.stringify(tasks, null, 2) + "\n", "utf-8");
  await writeFile(
    metaFilePath(cwd, base),
    JSON.stringify({ path: cwd, name: basename(cwd) }, null, 2) + "\n",
    "utf-8",
  );
}

function writeTasksToBaseSync(cwd: string, tasks: readonly TaskListItem[], base: string): void {
  const dir = taskProjectDir(cwd, base);
  mkdirSync(dir, { recursive: true });
  writeFileSync(tasksFilePath(cwd, base), JSON.stringify(tasks, null, 2) + "\n", "utf-8");
  writeFileSync(
    metaFilePath(cwd, base),
    JSON.stringify({ path: cwd, name: basename(cwd) }, null, 2) + "\n",
    "utf-8",
  );
}

async function migrateLegacyTasksIfNeeded(cwd: string): Promise<TaskListItem[] | null> {
  const legacyBase = legacyTasksBase();
  if (!legacyBase) return null;
  const targetFile = tasksFilePath(cwd);
  if (existsSync(targetFile)) return null;
  const legacyTasks = await readTasksFromBase(cwd, legacyBase);
  if (!legacyTasks) return null;
  await writeTasksToBase(cwd, legacyTasks, tasksBase());
  return legacyTasks;
}

function migrateLegacyTasksIfNeededSync(cwd: string): TaskListItem[] | null {
  const legacyBase = legacyTasksBase();
  if (!legacyBase) return null;
  const targetFile = tasksFilePath(cwd);
  if (existsSync(targetFile)) return null;
  const legacyTasks = readTasksFromBaseSync(cwd, legacyBase);
  if (!legacyTasks) return null;
  writeTasksToBaseSync(cwd, legacyTasks, tasksBase());
  return legacyTasks;
}

export async function loadTasks(cwd: string): Promise<TaskListItem[]> {
  const tasks = await readTasksFromBase(cwd, tasksBase());
  if (tasks) return tasks;
  return (await migrateLegacyTasksIfNeeded(cwd)) ?? [];
}

export function loadTasksSync(cwd: string): TaskListItem[] {
  return readTasksFromBaseSync(cwd, tasksBase()) ?? migrateLegacyTasksIfNeededSync(cwd) ?? [];
}

/** Append once for a retriable desktop add, without rewriting unreadable data or losing raw fields. */
export function appendTaskSync(cwd: string, task: TaskListItem): TaskListItem[] {
  function readStored(file: string): TaskListItem[] | null {
    let contents: string;
    try {
      contents = readFileSync(file, "utf-8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    const data = JSON.parse(contents) as unknown;
    if (!Array.isArray(data) || !data.every((row) => row && typeof row.id === "string" && row.id)) {
      throw new Error("Invalid task list");
    }
    return data as TaskListItem[];
  }

  const file = tasksFilePath(cwd);
  const legacy = legacyTasksBase();
  const tasks = readStored(file) ?? (legacy ? readStored(tasksFilePath(cwd, legacy)) : null) ?? [];
  if (tasks.some((row) => row.id === task.id)) return tasks.map((row) => normalizeTask(row)!);

  const next = [...tasks, task];
  mkdirSync(taskProjectDir(cwd), { recursive: true });
  try {
    writeFileSync(
      metaFilePath(cwd),
      JSON.stringify({ path: cwd, name: basename(cwd) }, null, 2) + "\n",
      { flag: "wx" },
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  // Replace atomically only after the whole list was written; never truncate the last good list.
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n", { flag: "wx" });
    renameSync(tmp, file);
  } catch (error) {
    try {
      unlinkSync(tmp);
    } catch {
      /* The temporary file may not exist. */
    }
    throw error;
  }
  return next.map((row) => normalizeTask(row)!);
}

export async function saveTasks(cwd: string, tasks: readonly TaskListItem[]): Promise<void> {
  await writeTasksToBase(cwd, tasks, tasksBase());
}

export function saveTasksSync(cwd: string, tasks: readonly TaskListItem[]): void {
  writeTasksToBaseSync(cwd, tasks, tasksBase());
}

/**
 * Drop every completed task and persist the pruned list, returning the
 * survivors. Used by the desktop app so finished tasks disappear from the Tasks
 * modal on completion instead of lingering with a "done" badge. No-op write
 * when nothing was done (keeps the file untouched on idle runs).
 */
export function pruneDoneTasksSync(cwd: string): TaskListItem[] {
  const tasks = loadTasksSync(cwd);
  const remaining = tasks.filter((task) => task.status !== "done" || task.result !== undefined);
  if (remaining.length !== tasks.length) saveTasksSync(cwd, remaining);
  return remaining;
}

export function getNextPendingTask(cwd: string): PendingTaskInfo | null {
  const pending = loadTasksSync(cwd).find((task) => task.status === "pending");
  if (!pending) return null;
  return {
    id: pending.id,
    title: pending.title,
    prompt: pending.prompt,
  };
}

export function markTaskInProgress(cwd: string, taskId: string): void {
  const tasks = loadTasksSync(cwd);
  if (tasks.length === 0) return;
  const updated = tasks.map((task) =>
    task.id === taskId ? { ...task, result: undefined, status: "in-progress" as const } : task,
  );
  saveTasksSync(cwd, updated);
}

/** A task's prompt plus the hint that has the agent mark it done. */
export function taskRunPrompt(
  task: Pick<TaskListItem, "id" | "title" | "prompt" | "text">,
): string {
  const prompt = task.prompt || task.text || task.title;
  return (
    `${prompt}\n\n---\nWhen you have fully completed this task, call the tasks tool to mark it done:\n` +
    `tasks({ action: "done", id: "${task.id.slice(0, 8)}" })`
  );
}
