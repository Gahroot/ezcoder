// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { addTask } from "./agent";

vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({ label: "main", setTitle: vi.fn() }),
}));
afterEach(clearMocks);

const id = "32f28836-11c6-432b-a9a0-c39cdeed0d11";

it.each([{}, { tasks: [] }, { error: "write failed" }])(
  "rejects a response without a task ack: %j",
  (response) => {
    mockIPC((command) => (command === "sidecar_port" ? 1 : response));
    return expect(addTask("Review", "Do review", id)).rejects.toThrow("did not acknowledge");
  },
);

it("waits for readiness and returns the full acknowledged list", async () => {
  const tasks = [{ id: "previous", result: { outcome: "completed", answer: "Keep this" } }, { id }];
  const calls = vi.fn((command: string) => (command === "sidecar_port" ? 1 : { tasks }));
  mockIPC(calls);
  await expect(addTask("Review", "Do review", id)).resolves.toEqual(tasks);
  expect(calls).toHaveBeenNthCalledWith(1, "sidecar_port", expect.anything());
  expect(calls).toHaveBeenNthCalledWith(2, "agent_add_task", {
    title: "Review",
    prompt: "Do review",
    requestId: id,
  });
});
