// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TasksModal } from "./TasksModal";
import type { ProjectTask } from "./agent";

afterEach(cleanup);

it("opens the answer belonging to each retained row, not the last run", () => {
  const tasks: ProjectTask[] = ["completed", "unfinished", "failed"].map((outcome, i) => ({
    id: String(i),
    title: `Review ${i}`,
    prompt: "review",
    createdAt: "",
    status: i === 0 ? "done" : "in-progress",
    result: {
      outcome: outcome as NonNullable<ProjectTask["result"]>["outcome"],
      answer: `Answer ${i}`,
    },
  }));
  render(
    <TasksModal
      tasks={tasks}
      running={false}
      onAdd={vi.fn()}
      onUpdate={vi.fn()}
      onRun={vi.fn()}
      onRunAll={vi.fn()}
      onDelete={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  for (const task of tasks) {
    const row = within(screen.getByText(task.title).parentElement!);
    expect(row.getByText(task.result!.outcome)).toBeTruthy();
    fireEvent.click(row.getByRole("button", { name: "View answer" }));
    expect(screen.getByText(task.result!.answer)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back to tasks" }));
  }
});

it("keeps the draft and last known rows until Add is acknowledged, and retries with the same request id", async () => {
  const existing: ProjectTask = {
    id: "existing",
    title: "Existing review",
    prompt: "review",
    createdAt: "",
    status: "done",
    result: { outcome: "completed", answer: "Keep this answer" },
  };
  let fail!: (error: string) => void;
  const onAdd = vi
    .fn<(title: string, prompt: string, requestId: string) => Promise<void>>()
    .mockImplementationOnce(
      () =>
        new Promise<void>((_, reject) => {
          fail = reject;
        }),
    )
    .mockResolvedValueOnce();
  render(
    <TasksModal
      tasks={[existing]}
      running={false}
      onAdd={onAdd}
      onUpdate={vi.fn()}
      onRun={vi.fn()}
      onRunAll={vi.fn()}
      onDelete={vi.fn()}
      onClose={vi.fn()}
    />,
  );

  fireEvent.click(screen.getByRole("button", { name: "+ Add task" }));
  const title = screen.getByPlaceholderText<HTMLInputElement>("Task title");
  const prompt = screen.getByPlaceholderText<HTMLTextAreaElement>(/Prompt sent to the agent/);
  fireEvent.change(title, { target: { value: " New review " } });
  fireEvent.change(prompt, { target: { value: " Review carefully " } });
  fireEvent.click(screen.getByRole("button", { name: "Add task" }));
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Adding…" }).disabled).toBe(true);
  expect(title.value).toBe(" New review ");
  expect(prompt.value).toBe(" Review carefully ");
  expect(screen.getByText(existing.title)).toBeTruthy();

  fail("agent disconnected");
  expect((await screen.findByRole("alert")).textContent).toContain("agent disconnected");
  expect(title.value).toBe(" New review ");
  expect(prompt.value).toBe(" Review carefully ");
  fireEvent.click(screen.getByRole("button", { name: "Retry add" }));
  expect(await screen.findByRole("button", { name: "+ Add task" })).toBeTruthy();
  expect(onAdd.mock.calls).toEqual([
    ["New review", "Review carefully", expect.any(String)],
    onAdd.mock.calls[0],
  ]);

  fireEvent.click(screen.getByRole("button", { name: "View answer" }));
  expect(screen.getByText("Keep this answer")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Back to tasks" }));
  fireEvent.click(screen.getByRole("button", { name: "+ Add task" }));
  expect(screen.getByPlaceholderText<HTMLInputElement>("Task title").value).toBe("");
});
