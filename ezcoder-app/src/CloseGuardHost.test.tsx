// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  ackCloseGuard,
  answerCloseGuard,
  onCloseGuard,
  quitApp,
  type CloseGuardPrompt,
} from "./agent";
import { CloseGuardHost } from "./CloseGuardHost";
import { HoldToQuit } from "./HoldToQuit";
import { Modal } from "./Modal";

vi.mock("./agent", () => ({
  ackCloseGuard: vi.fn(async () => true),
  answerCloseGuard: vi.fn(async () => {}),
  onCloseGuard: vi.fn(async () => () => {}),
  quitApp: vi.fn(async () => {}),
  runningAgentCount: vi.fn(async () => 2),
}));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("shows the guard in Classic and defaults to cancelling the native request", async () => {
  let deliver!: (prompt: CloseGuardPrompt) => void;
  vi.mocked(onCloseGuard).mockImplementationOnce(async (fn) => {
    deliver = fn;
    return () => {};
  });
  const closeSettings = vi.fn();
  render(
    <>
      <Modal title="Session settings" onClose={closeSettings}>
        Working
      </Modal>
      <CloseGuardHost />
    </>,
  );
  await act(async () => {
    deliver({ id: 5, kind: "quit", count: 2, titles: ["Release prep", "Tests"] });
  });
  expect(ackCloseGuard).toHaveBeenCalledWith(5);
  expect(screen.getByRole("dialog", { name: "Quit EZ Coder?" })).toBeTruthy();
  expect(screen.getByText("Release prep")).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancel" }));
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(answerCloseGuard).toHaveBeenCalledExactlyOnceWith(5, false);
  expect(closeSettings).not.toHaveBeenCalled();
  expect(screen.getByRole("dialog", { name: "Session settings" })).toBeTruthy();
});

it("shows and cancels Classic's Cmd+Q hold without invoking quit", async () => {
  render(<HoldToQuit />);
  await act(async () => {
    fireEvent.keyDown(window, { key: "q", metaKey: true });
  });
  expect(screen.getByText("Keep holding to quit · 2 agents still working")).toBeTruthy();
  fireEvent.keyUp(window, { key: "Meta" });
  expect(screen.getByText("Staying open")).toBeTruthy();
  expect(quitApp).not.toHaveBeenCalled();
});
