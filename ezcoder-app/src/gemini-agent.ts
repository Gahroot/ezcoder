import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import type {
  GeminiConfirmation,
  GeminiPreview,
  GeminiSource,
  GeminiState,
  GeminiTarget,
} from "@prestyj/protocol";

function action<T>(action: string, body: object = {}): Promise<T> {
  return invoke<T>("gemini_action", { action, body });
}

export function geminiFiles(query?: string) {
  return action<{ cwd: string; files: { path: string; name: string }[] }>("files", { query });
}

export function previewGemini(summary: string, files: string[]) {
  return action<GeminiPreview>("preview", { summary, files });
}

export function confirmGemini(preview: GeminiPreview) {
  return action<GeminiConfirmation>("confirm", { id: preview.id, cwd: preview.cwd });
}

export function openGemini(cwd: string, launch?: string) {
  const target: GeminiTarget = launch
    ? { kind: "gemini-subscription", launch }
    : { kind: "gemini-subscription" };
  return invoke<void>("open_session_window", {
    cwd,
    mode: "code",
    chatAgent: "general",
    sessionPath: null,
    target,
  });
}

export async function openGeminiSource(source: GeminiSource) {
  const windows = await invoke<{ label: string; sessionPath?: string }[]>("list_window_sessions");
  const live = windows.find((window) => window.sessionPath === source.sessionPath);
  if (live) {
    try {
      await invoke("focus_window", { label: live.label });
      return;
    } catch {
      // The window could have closed since the list was fetched; reopen its saved thread.
    }
  }
  await invoke("open_session_window", {
    cwd: source.cwd,
    sessionPath: source.sessionPath,
    mode: source.mode ?? "code",
    chatAgent: source.chatAgent ?? "general",
  });
}

export function readGeminiState() {
  return invoke<GeminiState>("agent_state");
}

export function listenGeminiState(receive: (state: GeminiState) => void) {
  return getCurrentWebviewWindow().listen<{ type: string; data: GeminiState }>(
    "agent-event",
    ({ payload }) => {
      if (payload.type === "gemini_state") receive(payload.data);
    },
  );
}

export const geminiActions = {
  send: (text: string) => action("prompt", { text }),
  sendDraft: () => action("prompt", { sendDraft: true }),
  stop: () => action("cancel"),
  signIn: () => action("sign-in"),
  dismiss: () => action("dismiss"),
  reconnect: () => action("reconnect"),
  configure: (id: string, value: string) => action("config", { id, value }),
  permission: (id: number, option?: string) => action("permission", { id, option }),
};
