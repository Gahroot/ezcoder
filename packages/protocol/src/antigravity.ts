export interface AntigravityConfig {
  id: string;
  name: string;
  category: "model" | "thought_level";
  currentValue: string;
  options: { value: string; name: string }[];
}

export interface AntigravityPermission {
  id: number;
  title: string;
  details?: string;
  options: {
    id: string;
    name: string;
    kind: "allow_once" | "allow_always" | "reject_once" | "reject_always";
  }[];
}

export type AntigravityUpdate =
  | { type: "text" | "thought"; text: string }
  | { type: "tool"; id: string; title?: string; status?: string }
  | { type: "config"; config: AntigravityConfig[] }
  | { type: "permission"; permission: AntigravityPermission }
  | { type: "permission_closed"; id: number }
  | { type: "disconnected"; message?: string };

export type AntigravityEvent = { connectionId: string; turnId?: string; update: AntigravityUpdate };

export type AntigravityRequest = { connectionId: string } & (
  | { action: "connect"; cwd: string; binary?: string }
  | { action: "sign_in" | "disconnect" }
  | { action: "cancel"; turnId: string }
  | { action: "config"; id: string; value: string }
  | { action: "prompt"; turnId: string; text: string }
  | { action: "permission"; id: number; optionId: string }
);

export type AntigravityErrorCode =
  "unavailable" | "incompatible" | "auth_required" | "login_failed" | "failed" | "closed";

export type AntigravityResponse =
  | { ok: true; config?: AntigravityConfig[]; stopReason?: string }
  | { ok: false; code: AntigravityErrorCode; message: string };
