// @vitest-environment jsdom
import type { ComponentProps } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { open } from "@tauri-apps/plugin-dialog";
import type { AntigravityEvent, AntigravityResponse, AntigravityUpdate } from "@prestyj/protocol";
import { AntigravitySession } from "./AntigravitySession";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));

afterEach(cleanup);

type Props = ComponentProps<typeof AntigravitySession>;
const Modal: Props["Modal"] = ({ children, onClose }) => (
  <div role="dialog">
    <button onClick={onClose}>Close</button>
    {children}
  </div>
);

it("signs in, uses advertised settings, and scopes streamed turns and controls to this connection", async () => {
  const request = vi.fn<Props["request"]>();
  let listener: ((event: AntigravityEvent) => void) | undefined;
  let finishPrompt: ((response: AntigravityResponse) => void) | undefined;
  const config = [
    {
      id: "model",
      name: "Model",
      category: "model" as const,
      currentValue: "hydrogen",
      options: [
        { value: "hydrogen", name: "Hydrogen" },
        { value: "neon", name: "Neon" },
      ],
    },
    {
      id: "effort",
      name: "Thinking level",
      category: "thought_level" as const,
      currentValue: "low",
      options: [{ value: "low", name: "Low" }],
    },
  ];
  request.mockImplementation(async (body, onEvent) => {
    if (body.action === "connect") {
      listener = onEvent;
      return { ok: false, code: "auth_required", message: "Sign in first" };
    }
    if (body.action === "sign_in" || body.action === "config") return { ok: true, config };
    if (body.action === "prompt")
      return new Promise((resolve) => {
        finishPrompt = resolve;
      });
    if (body.action === "cancel") finishPrompt?.({ ok: true, stopReason: "cancelled" });
    return { ok: true };
  });
  vi.mocked(open).mockResolvedValueOnce("/fixture/project");
  const { unmount } = render(
    <AntigravitySession Modal={Modal} request={request} onClose={vi.fn()} />,
  );

  expect(screen.getByRole("button", { name: "Connect" })).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByRole("button", { name: "Choose project folder" }));
  await screen.findByText("/fixture/project");
  fireEvent.click(screen.getByRole("button", { name: "Connect" }));
  const signIn = await screen.findByRole("button", {
    name: /sign in with a personal Google account/i,
  });
  expect(request.mock.calls[0][0]).toMatchObject({ action: "connect", cwd: "/fixture/project" });
  const connectionId = request.mock.calls[0][0].connectionId;
  fireEvent.click(signIn);
  const model = await screen.findByRole("combobox", { name: "Model" });
  expect(request).toHaveBeenCalledWith({ connectionId, action: "sign_in" });
  expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
    "Hydrogen",
    "Neon",
    "Low",
  ]);
  await act(async () => {
    fireEvent.change(model, { target: { value: "neon" } });
  });
  expect(request).toHaveBeenCalledWith({
    connectionId,
    action: "config",
    id: "model",
    value: "neon",
  });

  fireEvent.change(screen.getByRole("textbox", { name: "Prompt" }), {
    target: { value: "Read a fixture" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  const first = request.mock.lastCall?.[0];
  if (first?.action !== "prompt") throw new Error("Expected a prompt request");
  expect(first).toMatchObject({ connectionId, action: "prompt", text: "Read a fixture" });
  const emit = (update: AntigravityUpdate, id = connectionId, turnId = first.turnId) =>
    listener?.({ connectionId: id, turnId, update });
  act(() => {
    emit({ type: "text", text: "stale window" }, "other-connection");
    emit({ type: "text", text: "Reply from Antigravity" });
    emit({ type: "thought", text: "Thought from Antigravity" });
    emit({ type: "tool", id: "read", title: "Read fixture", status: "in_progress" });
    emit({
      type: "permission",
      permission: {
        id: 7,
        title: "Read fixture",
        details: "example.txt:3",
        options: [{ id: "deny", name: "Deny", kind: "reject_once" }],
      },
    });
  });
  expect(screen.queryByText("stale window")).toBeNull();
  expect(screen.getByText("Reply from Antigravity")).toBeTruthy();
  expect(screen.getByText("Thought from Antigravity")).toBeTruthy();
  expect(screen.getByText("Read fixture — in progress")).toBeTruthy();
  expect(screen.getByText("example.txt:3")).toBeTruthy();
  expect(request).not.toHaveBeenCalledWith(expect.objectContaining({ action: "permission" }));
  fireEvent.click(screen.getByRole("button", { name: "Deny" }));
  expect(request).toHaveBeenCalledWith({
    connectionId,
    action: "permission",
    id: 7,
    optionId: "deny",
  });
  act(() => emit({ type: "permission_closed", id: 7 }));
  expect(screen.queryByRole("button", { name: "Deny" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Stop" }));
  expect(await screen.findByText("Turn ended: cancelled")).toBeTruthy();
  expect(request).toHaveBeenCalledWith({ connectionId, action: "cancel", turnId: first.turnId });
  fireEvent.change(screen.getByRole("textbox", { name: "Prompt" }), {
    target: { value: "Another turn" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  const second = request.mock.lastCall?.[0];
  if (second?.action !== "prompt") throw new Error("Expected another prompt request");
  act(() => {
    emit({ type: "text", text: " (late)" });
    emit({ type: "text", text: "New reply" }, connectionId, second.turnId);
    emit({
      type: "permission",
      permission: {
        id: 8,
        title: "Old",
        options: [{ id: "old", name: "Stale approval", kind: "allow_once" }],
      },
    });
  });
  expect(screen.getByText("Reply from Antigravity (late)")).toBeTruthy();
  expect(screen.getByText("New reply")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Stale approval" })).toBeNull();
  unmount();
  expect(request).toHaveBeenLastCalledWith({ connectionId, action: "disconnect" });
});

it("preserves an actionable Connect error when the event stream closes first", async () => {
  const request = vi.fn<Props["request"]>(async (body, listener) => {
    if (body.action !== "connect") return { ok: true };
    listener?.({
      connectionId: body.connectionId,
      update: { type: "disconnected", message: "The event stream ended." },
    });
    return { ok: false, code: "unavailable", message: "Install agy or choose its executable." };
  });
  vi.mocked(open).mockResolvedValueOnce("/fixture/project");
  render(<AntigravitySession Modal={Modal} request={request} onClose={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Choose project folder" }));
  await screen.findByText("/fixture/project");
  fireEvent.click(screen.getByRole("button", { name: "Connect" }));
  expect(await screen.findByText("Install agy or choose its executable.")).toBeTruthy();
  expect(screen.queryByText("The event stream ended.")).toBeNull();
});
