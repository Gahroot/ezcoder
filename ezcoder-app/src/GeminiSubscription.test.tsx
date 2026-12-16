// @vitest-environment jsdom
import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { GeminiPreview, GeminiState } from "@prestyj/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { ModelSelect as ClassicPicker } from "./ModelSelect";
import { ModelSelect as StudioPicker } from "./studio/ModelSelect";
import { GeminiHandoffDialog, GEMINI_ACCESS_NOTICE } from "./GeminiHandoffDialog";
import { GEMINI_LABEL } from "./gemini-label";
import { GeminiWindow } from "./GeminiWindow";
import type * as Agent from "./agent";

const bridge = vi.hoisted(() => ({ listen: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({ listen: bridge.listen }),
}));
vi.mock("./agent", async (original) => ({
  ...(await original<typeof Agent>()),
  waitForReady: vi.fn(async () => {}),
  reportWindowSession: vi.fn(async () => {}),
}));

const cwd = "/project/.worktrees/linked-checkout";
const target = { kind: "gemini-subscription" } as const;
const source = { cwd, sessionPath: "/test/native.jsonl", mode: "code" } as const;
const draft: GeminiPreview = {
  cwd,
  id: "previewed",
  summary: "Explain the fixture",
  files: [{ path: "notes.txt", text: "Exact text selected for review." }],
};
const ready: GeminiState = {
  status: "ready",
  cwd,
  config: [],
  transcript: [],
  busy: false,
  source,
  draft,
};
const calls = vi.mocked(invoke);
let receive: ((event: { payload: { type: string; data: GeminiState } }) => void) | undefined;
let state: GeminiState;

beforeEach(() => {
  state = ready;
  bridge.listen.mockImplementation(async (_event, handler: typeof receive) => {
    receive = handler;
    return vi.fn();
  });
  calls.mockImplementation(async (command, args) => {
    if (command === "window_restore_target")
      return { target, mode: "code", cwd, sessionPath: null };
    if (command === "agent_state") return state;
    if (command === "open_session_window" || command === "focus_window") return undefined;
    if (command === "list_window_sessions")
      return [{ label: "source-window", sessionPath: source.sessionPath }];
    if (command === "gemini_action" && args && "action" in args) {
      if (args.action === "files")
        return { cwd, files: [{ path: "notes.txt", name: "notes.txt" }] };
      if (args.action === "preview") return draft;
      if (args.action === "confirm") return { cwd, launch: "one-use-launch" };
      if (["prompt", "sign-in", "dismiss"].includes(String(args.action))) return { ok: true };
    }
    throw new Error(`Unexpected mock Tauri command: ${command}`);
  });
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  document.documentElement.classList.remove("platform-macos");
  receive = undefined;
});

const actionCalls = (action: string) =>
  calls.mock.calls.filter(
    ([command, args]) =>
      command === "gemini_action" && !!args && "action" in args && args.action === action,
  );

function PickAndLaunch({
  Picker,
  onSelect,
  linked,
}: {
  Picker: typeof ClassicPicker | typeof StudioPicker;
  onSelect: (id: string) => void;
  linked?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Picker
        models={[{ provider: "gemini", id: "gemini-4-neon", name: "Gemini 4 Neon" }]}
        currentModel="gemini-4-neon"
        title="Switch model"
        onSelect={onSelect}
        onOpenGemini={() => setOpen(true)}
      />
      {open && <GeminiHandoffDialog linked={Boolean(linked)} onClose={() => setOpen(false)} />}
    </>
  );
}

function chooseSubscription(native: boolean) {
  if (native) {
    const option = screen.getByRole<HTMLOptionElement>("option", { name: GEMINI_LABEL });
    fireEvent.change(screen.getByRole("combobox"), { target: { value: option.value } });
  } else {
    fireEvent.click(screen.getByRole("button", { name: "Gemini 4 Neon" }));
    fireEvent.click(screen.getByRole("menuitem", { name: GEMINI_LABEL }));
  }
}

for (const [layout, Picker] of [
  ["Classic", ClassicPicker],
  ["Studio", StudioPicker],
] as const) {
  describe(layout, () => {
    it.each([true, false])(
      "opens a separate session, not a model swap (native popup=%s)",
      async (native) => {
        if (native) document.documentElement.classList.add("platform-macos");
        const selectNativeModel = vi.fn();
        render(<PickAndLaunch Picker={Picker} onSelect={selectNativeModel} />);
        chooseSubscription(native);
        await screen.findByText(cwd);
        expect(screen.getByText(GEMINI_ACCESS_NOTICE)).toBeTruthy();
        expect(selectNativeModel).not.toHaveBeenCalled();
        expect(calls).not.toHaveBeenCalledWith("open_session_window", expect.anything());
        fireEvent.click(screen.getByRole("button", { name: "Confirm and open session" }));
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        expect(actionCalls("files")).toEqual([
          ["gemini_action", { action: "files", body: { query: undefined } }],
        ]);
        expect(calls).toHaveBeenCalledWith("open_session_window", {
          cwd,
          mode: "code",
          chatAgent: "general",
          sessionPath: null,
          target,
        });
        expect(actionCalls("prompt")).toEqual([]);
      },
    );

    it("reviews exactly the selected files and discards a cancelled review without confirming", async () => {
      render(<PickAndLaunch Picker={Picker} onSelect={vi.fn()} linked />);
      chooseSubscription(false);
      await screen.findByText(cwd);
      expect(screen.getByText(GEMINI_ACCESS_NOTICE)).toBeTruthy();
      fireEvent.change(screen.getByRole("textbox", { name: "Summary" }), {
        target: { value: draft.summary },
      });
      const file = await screen.findByRole<HTMLInputElement>("checkbox", { name: "notes.txt" });
      expect(file.checked).toBe(false);
      fireEvent.click(file);
      fireEvent.click(screen.getByRole("button", { name: "Review first prompt" }));
      await screen.findByText(draft.files[0].text);
      expect(actionCalls("preview")).toEqual([
        [
          "gemini_action",
          { action: "preview", body: { summary: draft.summary, files: ["notes.txt"] } },
        ],
      ]);
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(actionCalls("confirm")).toEqual([]);
      expect(actionCalls("prompt")).toEqual([]);
      expect(calls).not.toHaveBeenCalledWith("open_session_window", expect.anything());
    });
  });
}

async function renderGeminiWindow(onReady?: () => void) {
  await act(async () => {
    render(<GeminiWindow onReady={onReady}>Native conversation</GeminiWindow>);
    // Wait for the real lazy module inside act rather than timing its Suspense retry.
    await import("./GeminiSubscription");
  });
}

it("confirms the linked checkout before launching and sends the staged draft only on Send to Gemini", async () => {
  const dialog = render(<GeminiHandoffDialog linked onClose={vi.fn()} />);
  const file = await screen.findByRole("checkbox", { name: "notes.txt" });
  fireEvent.change(screen.getByRole("textbox", { name: "Summary" }), {
    target: { value: draft.summary },
  });
  fireEvent.click(file);
  fireEvent.click(screen.getByRole("button", { name: "Review first prompt" }));
  await screen.findByText(draft.files[0].text);
  expect(actionCalls("confirm")).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Confirm and open session" }));
  await waitFor(() =>
    expect(calls).toHaveBeenLastCalledWith("open_session_window", {
      cwd,
      mode: "code",
      chatAgent: "general",
      sessionPath: null,
      target: { ...target, launch: "one-use-launch" },
    }),
  );
  expect(actionCalls("confirm")).toEqual([
    ["gemini_action", { action: "confirm", body: { id: draft.id, cwd } }],
  ]);
  dialog.unmount();

  const markReady = vi.fn();
  await renderGeminiWindow(markReady);
  const send = await screen.findByRole("button", { name: "Send to Gemini" });
  expect(markReady).toHaveBeenCalledOnce();
  expect(screen.queryByText("Native conversation")).toBeNull();
  expect(screen.getByText(draft.files[0].text)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Open source conversation" }));
  await waitFor(() =>
    expect(calls).toHaveBeenCalledWith("focus_window", { label: "source-window" }),
  );
  await waitFor(() => expect((send as HTMLButtonElement).disabled).toBe(false));
  expect(actionCalls("prompt")).toEqual([]);
  fireEvent.click(send);
  await waitFor(() =>
    expect(actionCalls("prompt")).toEqual([
      ["gemini_action", { action: "prompt", body: { sendDraft: true } }],
    ]),
  );
});

it("offers dismissible Google sign-in without sending a staged draft", async () => {
  state = { ...ready, status: "auth_required" };
  await renderGeminiWindow();
  fireEvent.click(await screen.findByRole("button", { name: "Sign in with Google" }));
  await waitFor(() => expect(actionCalls("sign-in")).toHaveLength(1));
  act(() =>
    receive?.({
      payload: { type: "gemini_state", data: { ...state, status: "connecting", signingIn: true } },
    }),
  );
  expect(screen.getByText("Waiting for Google sign-in…")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Dismiss sign-in" }));
  await waitFor(() => expect(actionCalls("dismiss")).toHaveLength(1));
  expect(actionCalls("prompt")).toEqual([]);
});
