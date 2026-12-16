import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { appendTaskSync, taskProjectDir, type TaskListItem } from "./task-store.js";

let dir: string;
const cwd = "/fixture-project";
const task: TaskListItem = {
  id: "new-id",
  title: "New task",
  prompt: "Do it",
  status: "pending",
  createdAt: "2026-11-30T00:00:00Z",
};
const taskFile = () => path.join(taskProjectDir(cwd), "tasks.json");

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "ez-task-append-"));
  vi.stubEnv("EZCODER_TASKS_BASE", dir);
  await mkdir(taskProjectDir(cwd));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

it("reuses the request id after a lost ack and preserves existing result and raw fields", async () => {
  const previous = {
    id: "existing",
    text: "Legacy task",
    status: "done",
    extra: "Keep this field",
    result: { outcome: "completed", answer: "Keep this answer" },
  };
  await writeFile(taskFile(), JSON.stringify([previous]));
  const first = appendTaskSync(cwd, task);
  expect(first).toEqual([
    expect.objectContaining({ id: previous.id, result: previous.result, title: "Legacy task" }),
    task,
  ]);
  expect(appendTaskSync(cwd, task)).toEqual(first);
  expect(JSON.parse(await readFile(taskFile(), "utf8"))).toEqual([previous, task]);
});

it.each(["{ broken JSON", '{ "tasks": [] }'])(
  "fails closed on an unreadable list and keeps the original bytes",
  async (contents) => {
    await writeFile(taskFile(), contents);
    expect(() => appendTaskSync(cwd, task)).toThrow();
    expect(await readFile(taskFile(), "utf8")).toBe(contents);
  },
);
