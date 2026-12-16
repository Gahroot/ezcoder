import type { TrayIntent, WorkspaceMode } from "./agent";
import type { EntryView } from "./app-entry-view";

type TrayModeIntent = Extract<
  TrayIntent,
  "play" | "new-chat" | "new-code" | "new-goal" | "new-motion"
>;

/** Where a tray "new …" item lands in Classic: the workspace mode and its Home entry view. */
export function trayModeTarget(intent: TrayModeIntent): {
  mode: WorkspaceMode;
  entryView: EntryView;
} {
  switch (intent) {
    case "new-chat":
      return { mode: "chat", entryView: "chats" };
    case "new-motion":
      return { mode: "motion", entryView: "motion" };
    // Classic has no Play or tray-started goal flow; both start from the code picker.
    case "play":
    case "new-code":
    case "new-goal":
      return { mode: "code", entryView: "projects" };
  }
}
