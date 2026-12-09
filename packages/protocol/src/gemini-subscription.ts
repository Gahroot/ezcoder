import type { ChatAgentId } from "./chat.js";
import type { WorkspaceMode } from "./session.js";

export type GeminiTarget = { kind: "gemini-subscription" } & (
  | { launch?: never; record?: never }
  | { launch: string; record?: never }
  | { record: string; launch?: never }
);

export interface GeminiSource {
  cwd: string;
  sessionPath: string;
  mode?: WorkspaceMode;
  chatAgent?: ChatAgentId;
}

export interface GeminiPreview {
  id: string;
  cwd: string;
  summary: string;
  files: { path: string; text: string }[];
}

export interface GeminiConfirmation {
  launch: string;
  cwd: string;
}

export interface GeminiAcpConfig {
  id: string;
  name: string;
  category: "model" | "thought_level";
  currentValue: string;
  options: { value: string; name: string }[];
}

export interface GeminiAcpPermission {
  id: number;
  title: string;
  details?: string;
  options: { id: string; name: string; kind: "allow_once" | "reject_once" }[];
}

export type GeminiAcpErrorCode =
  | "unavailable"
  | "incompatible"
  | "auth_required"
  | "login_failed"
  | "failed"
  | "closed"
  /** Google disabled Antigravity on this account; nothing starts agy until restart. */
  | "suspended"
  /** This daemon already runs its limit of agy processes. */
  | "busy"
  /** Google reported a rate limit or spent quota; never retried automatically. */
  | "quota";

export type GeminiAcpUpdate =
  | { type: "text" | "thought" | "user"; text: string }
  | { type: "tool"; id: string; title?: string; status?: string; diffs?: GeminiDiff[] }
  | { type: "config"; config: GeminiAcpConfig[] }
  | { type: "permission"; permission: GeminiAcpPermission }
  | { type: "permission_closed"; id: number }
  | { type: "disconnected"; message?: string };

export interface GeminiDiff {
  path: string;
  oldText?: string;
  newText: string;
}

export interface GeminiState {
  cwd: string;
  source?: GeminiSource;
  draft?: GeminiPreview;
  config: GeminiAcpConfig[];
  record?: string;
  status: "connecting" | "ready" | GeminiAcpErrorCode;
  message?: string;
  busy: boolean;
  promptId?: string;
  signingIn?: boolean;
  permission?: GeminiAcpPermission;
  transcript: Exclude<
    GeminiAcpUpdate,
    { type: "config" | "permission" | "permission_closed" | "disconnected" }
  >[];
}
