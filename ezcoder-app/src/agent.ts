// Client bridge to the Node agent sidecar — routed entirely through Rust IPC.
// The webview is served from a secure `tauri://` origin, so it cannot fetch the
// sidecar's plain-HTTP endpoints directly (mixed-content). Rust proxies for us:
//   - invoke("agent_state" | "agent_prompt" | "agent_cancel")
//   - listen("agent-event")  ← forwarded SSE frames
import { invoke } from "@tauri-apps/api/core";
import { withModelDescription } from "./provider-labels";
import type { GeminiTarget } from "@prestyj/protocol";
import type { ChatErrorData } from "./chat-error";
import type { HostedGoalRun } from "./goal-hosted";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { error as logError, info as logInfo } from "@tauri-apps/plugin-log";

// Per-window event bus. The Rust side emits agent traffic with `emit_to` the
// specific window label, so each window must listen on ITS OWN webview target —
// a global `listen` (target "Any") would never receive window-scoped events.
// This is what keeps multiple project windows fully isolated.
const appWindow = getCurrentWebviewWindow();

/** This webview's window label (`main` for the first window, `project-N` for
 *  windows opened via the Windows button). */
export const windowLabel = appWindow.label;

/** True for secondary windows opened via the Windows button (not the main one). */
export const isSecondaryWindow = appWindow.label !== "main";

/** Set the native (macOS overlay) window title bar text for THIS window. */
export function setWindowTitle(title: string): void {
  void appWindow.setTitle(title).catch(() => {});
}

export interface SubAgentStatePayload {
  agent_id: string;
  task_name: string;
  state: "starting" | "running" | "completed" | "failed" | "interrupted" | "closed";
  started_at: number;
  updated_at: number;
  elapsed_ms: number;
  current_activity?: string;
  turn_count: number;
  tool_use_count: number;
  token_usage: {
    input: number;
    output: number;
    cacheRead?: number;
    cacheWrite?: number;
  };
  output?: string;
  error?: string;
  /** Paired machine the agent runs on ("auto"/"cloud" until picked); absent = this computer. */
  machine?: string;
}

export interface SidecarEvent {
  type: string;
  data: unknown;
}

export interface MemoryChangeEvent extends SidecarEvent {
  type: "memory_change";
  data: { count: number };
}

export function isMemoryChangeEvent(event: SidecarEvent): event is MemoryChangeEvent {
  return (
    event.type === "memory_change" &&
    typeof event.data === "object" &&
    event.data !== null &&
    typeof (event.data as { count?: unknown }).count === "number"
  );
}

export interface JiwaChangeEvent extends SidecarEvent {
  type: "jiwa_change";
  data: { count: number };
}

export function isJiwaChangeEvent(event: SidecarEvent): event is JiwaChangeEvent {
  return (
    event.type === "jiwa_change" &&
    typeof event.data === "object" &&
    event.data !== null &&
    typeof (event.data as { count?: unknown }).count === "number"
  );
}

/** A background process (bash run_in_background), mirrored from the sidecar. */
export interface BackgroundTask {
  id: string;
  pid: number;
  command: string;
  startedAt: number;
  /** null while running; a number once the process has exited. */
  exitCode: number | null;
}

export type WorkspaceMode = "code" | "chat" | "motion";
export type ChatAgentId = "general" | "therapist" | "research";

/**
 * Product name shown when a window has no project context to title it. A Goal
 * window is a code-mode session whose agent is EZ Goals.
 */
export function workspaceProductName(mode: WorkspaceMode, isGoal = false): string {
  if (isGoal) return "EZ Goals";
  return mode === "chat" ? "EZ Chat" : mode === "motion" ? "EZ Motion" : "EZ Coder";
}

export type MemoryCategory =
  "identity" | "preference" | "project" | "relationship" | "health" | "other";

export interface Memory {
  id: string;
  text: string;
  category: MemoryCategory;
  importance: number;
  createdAt: string;
  updatedAt: string;
}

export interface MemorySnapshot {
  memories: Memory[];
  softLimit: number;
  hardLimit: number;
}

export type JiwaCategory =
  "identity" | "voice" | "interaction" | "boundaries" | "workflow" | "other";

export interface JiwaEntry {
  id: string;
  text: string;
  category: JiwaCategory;
  importance: number;
  createdAt: string;
  updatedAt: string;
}

export interface JiwaSnapshot {
  jiwa: JiwaEntry[];
  softLimit: number;
  hardLimit: number;
}

/** Title-bar progress only; never substitutes for the agent's verification gate. */
export interface GitHubCI {
  key: string;
  url: string;
  total: number;
  completed: number;
  failed: number;
  active: boolean;
  conclusion: "success" | "failure" | "cancelled" | null;
  stale?: boolean;
}

export interface AgentState {
  provider: string;
  model: string;
  cwd: string;
  mode: WorkspaceMode;
  chatAgent?: ChatAgentId;
  /** The session's first user prompt; a chat window's title. Absent until there is one. */
  sessionTitle?: string;
  sessionPath?: string | null;
  running: boolean;
  runState?: "idle" | "running" | "cancelling";
  /** Current reasoning level, or null when thinking is off. May be absent on
   * frames from older sidecars / partial model_change spreads. */
  thinkingLevel?: string | null;
  /** Levels this provider/model supports, in cycle order. May be absent. */
  supportedThinkingLevels?: string[];
  /** True while the agent is in read-only plan mode. */
  planMode?: boolean;
  /** Token budget for the active model — denominator for the context meter. */
  contextWindow?: number;
  /** Current git branch of the project cwd, or null when not a repo. */
  gitBranch?: string | null;
  /** True when the project cwd is inside a git work tree. */
  isGitRepo?: boolean;
  /** Tracked, staged, and untracked files not yet committed. */
  gitDirtyFileCount?: number;
  /** Open GitHub issues for the project's origin repo, or null when unknown
   *  (gh CLI missing/unauthed, or origin isn't GitHub). Absent on older sidecars. */
  gitHubIssues?: number | null;
  /** Open GitHub pull requests for the project's origin repo (see gitHubIssues). */
  gitHubPRs?: number | null;
  /** Web URL of the project's GitHub origin repo (title-bar chip links). */
  gitHubRepoUrl?: string | null;
  /** GitHub Actions for the current commit; null when no runs are available. */
  gitHubCI?: GitHubCI | null;
  /** Raw Project Health from the sidecar (code mode); validate with
   *  `parseProjectHealth` before use. null until the first scan lands. */
  projectHealth?: unknown;
  /** Extra workspace roots added with /add-dir. Absent on older sidecars. */
  additionalRoots?: string[];
  /** True when the active model can accept native video input. */
  supportsVideo?: boolean;
  supportsAudio?: boolean;
  /** Autopilot (auto-review) toggle for this window's project. Per-window,
   *  persisted server-side; absent on frames from older sidecars. */
  autopilot?: boolean;
  /** Provider of the model Nolan (mentor + autopilot) uses next turn. */
  nolanProvider?: string;
  /** The model Nolan uses next turn — his pin when set, else EZ Coder's model.
   *  Absent on frames from older sidecars (footer falls back to `model`). */
  nolanModel?: string;
  /** True when Nolan is pinned to his own model (not following EZ Coder). */
  nolanModelOverride?: boolean;
  /** Live background tasks (footer indicator). */
  tasks?: BackgroundTask[];
  /** Set when this window is a Goal's coordinator; null/absent otherwise. */
  goal?: GoalStateInfo | null;
  /** Questions still waiting on the user (validate with `parseOpenAskPrompts`). */
  openAskPrompts?: unknown;
  /** The user's `!` commands whose output hasn't reached the agent yet. */
  pendingShellRuns?: string[];
  /** Cold-prompt-cache status (sidecar /state + `cache_expiry` event). Null when
   *  the route has no known cache TTL or the chat is empty; absent on older sidecars. */
  cacheExpiry?: CacheExpiryStatus | null;
}

/** Mirrors ezcoder `core/cache-expiry.ts` CacheExpiryStatus. */
export interface CacheExpiryStatus {
  sessionId?: string;
  provider: string;
  ttlMs: number;
  confidence: "expired" | "may_be_cold";
  ttlSource: string;
  lastRequestAt: number | null;
  expiresAt: number | null;
  expired: boolean;
  reason: "idle" | "age_unknown" | "identity_changed" | null;
  /** Tokens the next request re-reads at full price. */
  prefixTokens: number;
  minTokens: number;
  /** expired AND prefixTokens >= minTokens. */
  notable: boolean;
  estimatedExtraCostUsd: number | null;
}

/** A project task from the ~/.ezcoder-tasks store (the agent's `tasks` tool). */
export interface ProjectTask {
  result?: { outcome: "completed" | "unfinished" | "failed"; answer: string };
  id: string;
  title: string;
  prompt: string;
  status: "pending" | "in-progress" | "done";
  createdAt: string;
}

/**
 * List this project's tasks (pending / in-progress / done).
 *
 * Waits for the window's sidecar to be ready first: the Tasks button / Ctrl+T
 * can fire while a sidecar is still booting or mid-respawn (project switch,
 * workspace restore), when `agent_tasks` would throw "sidecar not ready" and we
 * used to silently return `[]` — rendering identically to a genuinely empty
 * list and leaving the modal stuck on "No tasks yet" even though tasks exist.
 * Throws on a real failure so callers can distinguish a load error from empty.
 */
export async function listTasks(): Promise<ProjectTask[]> {
  await waitForReady();
  const res = await invoke<{ tasks: ProjectTask[] }>("agent_tasks");
  return res.tasks ?? [];
}

/** Run a single task end-to-end in its own fresh session. */
export async function runTask(id: string): Promise<void> {
  try {
    await invoke("agent_run_tasks", { id, all: false });
  } catch (e) {
    await logError(`agent_run_tasks failed: ${String(e)}`);
  }
}

/** Run every pending task sequentially (a fresh session each), in order. */
export async function runAllTasks(): Promise<void> {
  try {
    await invoke("agent_run_tasks", { id: null, all: true });
  } catch (e) {
    await logError(`agent_run_tasks failed: ${String(e)}`);
  }
}

/** Add a task (title + optional prompt). Returns the full updated list. */
export async function addTask(
  title: string,
  prompt: string,
  requestId: string,
): Promise<ProjectTask[]> {
  await waitForReady();
  const res = await invoke<{ tasks?: ProjectTask[] }>("agent_add_task", {
    title,
    prompt,
    requestId,
  });
  if (!Array.isArray(res?.tasks) || !res.tasks.some((task) => task?.id === requestId)) {
    throw new Error("The agent did not acknowledge the new task.");
  }
  return res.tasks;
}

/**
 * Update a task's status / title / prompt by id. Omit a field to leave it
 * unchanged. Returns the full updated list.
 */
export async function updateTask(
  id: string,
  patch: { status?: ProjectTask["status"]; title?: string; prompt?: string },
): Promise<ProjectTask[]> {
  try {
    const res = await invoke<{ tasks: ProjectTask[] }>("agent_update_task", {
      id,
      status: patch.status ?? null,
      title: patch.title ?? null,
      prompt: patch.prompt ?? null,
    });
    return res.tasks ?? [];
  } catch (e) {
    await logError(`agent_update_task failed: ${String(e)}`);
    return [];
  }
}

/** Delete a task by id. Returns the remaining tasks. */
export async function deleteTask(id: string): Promise<ProjectTask[]> {
  try {
    const res = await invoke<{ tasks: ProjectTask[] }>("agent_delete_task", { id });
    return res.tasks ?? [];
  } catch (e) {
    await logError(`agent_delete_task failed: ${String(e)}`);
    return [];
  }
}

/** Mirrors ezcoder `core/checklist-store.ts` ChecklistStatus. */
export type ChecklistStatus = "not-run" | "not-applicable" | "due" | "passed" | "needs-work";

/** One project health-checklist item joined with its recorded result (ChecklistRow). */
export interface ChecklistEntry {
  id: string;
  group: string;
  title: string;
  description: string;
  check: string;
  skill: string | null;
  setupCommand: string | null;
  status: ChecklistStatus;
  checkedAt: string | null;
  commit: string | null;
  uncommittedChanges: boolean;
  result: "pass" | "issues" | "not-applicable" | null;
  summary: string | null;
  findings: string[];
  /** Findings the owner chose to leave as is; they don't block a pass. */
  accepted?: string[];
  evidence: string[];
  /** Read-only setup observations, not an audit result. */
  detection?: { summary: string; facts: string[] } | null;
  /** The instructions Check sends to the agent (built by the sidecar from the item). */
  runPrompt: string | null;
  /** The project's commit or working tree changed after this result was recorded. */
  changedSinceCheck?: boolean;
}

export interface ChecklistSnapshot {
  staleAfterDays: number;
  items: ChecklistEntry[];
  detectionWarnings?: string[];
}

function checklistObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function checklistStrings(value: unknown, maxLength: number): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= 10 &&
    value.every((line) => typeof line === "string" && line.length <= maxLength)
  );
}
function checklistEntry(value: unknown): value is ChecklistEntry {
  if (!checklistObject(value)) return false;
  const text = (key: string, max: number): boolean =>
    typeof value[key] === "string" && value[key].length <= max;
  const nullable = (key: string, max: number): boolean => value[key] === null || text(key, max);
  const detection = value.detection;
  return (
    text("id", 80) &&
    /^[a-z0-9-]+$/.test(String(value.id)) &&
    text("group", 100) &&
    text("title", 200) &&
    text("description", 2000) &&
    text("check", 5000) &&
    nullable("skill", 100) &&
    nullable("setupCommand", 100) &&
    nullable("runPrompt", 16000) &&
    ["not-run", "not-applicable", "due", "passed", "needs-work"].includes(String(value.status)) &&
    [null, "pass", "issues", "not-applicable"].includes(value.result as string | null) &&
    (value.checkedAt === null ||
      (text("checkedAt", 40) && Number.isFinite(Date.parse(String(value.checkedAt))))) &&
    (value.commit === null ||
      (text("commit", 64) && /^[0-9a-f]{4,64}$/i.test(String(value.commit)))) &&
    typeof value.uncommittedChanges === "boolean" &&
    (value.changedSinceCheck === undefined || typeof value.changedSinceCheck === "boolean") &&
    nullable("summary", 300) &&
    checklistStrings(value.findings, 300) &&
    (value.accepted === undefined || checklistStrings(value.accepted, 300)) &&
    checklistStrings(value.evidence, 200) &&
    (detection === undefined ||
      detection === null ||
      (checklistObject(detection) &&
        typeof detection.summary === "string" &&
        detection.summary.length <= 300 &&
        checklistStrings(detection.facts, 300)))
  );
}

/** Read the project health checklist. `null` when it can't be read. */
export async function getChecklist(): Promise<ChecklistSnapshot | null> {
  try {
    await waitForReady();
    const res: unknown = await invoke("agent_checklist");
    if (
      !checklistObject(res) ||
      typeof res.staleAfterDays !== "number" ||
      !Number.isFinite(res.staleAfterDays) ||
      res.staleAfterDays < 1 ||
      !Array.isArray(res.items) ||
      res.items.length === 0 ||
      res.items.length > 64 ||
      !res.items.every(checklistEntry) ||
      new Set(res.items.map((item) => item.id)).size !== res.items.length ||
      (res.detectionWarnings !== undefined && !checklistStrings(res.detectionWarnings, 300))
    ) {
      await logError("agent_checklist returned an invalid snapshot");
      return null;
    }
    return {
      staleAfterDays: res.staleAfterDays,
      items: res.items,
      detectionWarnings: res.detectionWarnings ?? [],
    };
  } catch (e) {
    await logError(`agent_checklist failed: ${String(e)}`);
    return null;
  }
}

export async function listMemories(): Promise<MemorySnapshot> {
  await waitForReady();
  return invoke<MemorySnapshot>("agent_memories");
}

export async function deleteMemory(id: string): Promise<MemorySnapshot> {
  await waitForReady();
  return invoke<MemorySnapshot>("agent_delete_memory", { id });
}

export async function listJiwa(): Promise<JiwaSnapshot> {
  await waitForReady();
  return invoke<JiwaSnapshot>("agent_jiwa");
}

export async function deleteJiwa(id: string): Promise<JiwaSnapshot> {
  await waitForReady();
  return invoke<JiwaSnapshot>("agent_delete_jiwa", { id });
}

export interface ThinkingState {
  thinkingLevel: string | null;
  supportedThinkingLevels: string[];
}

export interface ModelOption {
  id: string;
  name: string;
  provider: string;
  /** True for a locally hosted model (Ollama, or a user-added endpoint). */
  local?: boolean;
  /** Display name of the local endpoint serving it, e.g. "Ollama". */
  endpoint?: string;
  /** Local models only: false means it can't call tools, so it can't run the agent. */
  supportsTools?: boolean;
  contextWindow?: number;
  /** False when the local server didn't report a real context length (we guessed). */
  contextWindowKnown?: boolean;
  supportsThinking?: boolean;
}

export interface SlashCommand {
  name: string;
  aliases: string[];
  description: string;
  /** "built-in" prompt template or a user ".ezcoder/commands" custom command. */
  source?: "built-in" | "custom";
}

export interface DiscoveredProject {
  name: string;
  path: string;
  lastActiveDisplay: string;
  sources: string[];
}

/** Store a session row came from; absent means a native EZ Coder session. */
export type SessionSource = "ezcoder" | "claude-code" | "codex";

export interface RecentSession {
  id: string;
  path: string;
  preview: string;
  lastActiveDisplay: string;
  messageCount: number;
  chatAgent?: ChatAgentId;
  /**
   * Absent (or `ezcoder`) means this resumes directly. A foreign value means
   * `path` is that tool's own transcript, imported before it opens.
   */
  source?: SessionSource;
}

export interface SwitchModelResult extends ThinkingState {
  provider: string;
  model: string;
}

/** Result of pinning/clearing Nolan's model — his effective model afterward. */
export interface SwitchNolanModelResult {
  nolanProvider: string;
  nolanModel: string;
  nolanModelOverride: boolean;
}

export async function getState(): Promise<AgentState> {
  return invoke<AgentState>("agent_state");
}

// ── Progress (Ranks) ─────────────────────────────────────────────────────

/** One named rank of the 1000-level ladder, as computed by the sidecar.
 *  Ranks span 10 levels above level 50, so `level` is the rank's first level. */
export interface RankLadderEntry {
  level: number;
  name: string;
  tier: number;
  tierName: string;
  effectId: string;
  xpRequired: number;
}

export interface LevelUpEvent {
  from: number;
  to: number;
  rankName: string;
}

/** XP/rank snapshot — fully computed sidecar-side; the webview renders it verbatim. */
export interface ProgressSnapshot {
  level: number;
  rankName: string;
  tier: number;
  tierName: string;
  tierGlyph: string;
  effectId: string;
  xp: number;
  xpIntoLevel: number;
  xpForLevel: number;
  percent: number;
  streak: { current: number; best: number };
  totals: { prompts: number; commits: number; linesShipped: number; projects: number };
  xpBySource: { prompts: number; commits: number; streakBonus: number };
  memberSince: string;
  ladder: RankLadderEntry[];
  levelUp: LevelUpEvent | null;
  eventNonce: string | null;
  /** True only on the frame sent to the window whose run earned the XP —
   *  gates window-local feedback (sounds, XP chips). Absent on GET /progress. */
  origin?: boolean;
}

/** Fetch the current XP/rank snapshot (initial paint; live updates ride `progress` frames). */
export async function getProgress(): Promise<ProgressSnapshot> {
  await waitForReady();
  return invoke<ProgressSnapshot>("agent_progress");
}

/** Non-2xx sidecar errors throw from the proxy; also reject a malformed body. */
function keepAwakeEnabled(result: { enabled?: unknown; error?: unknown }): boolean {
  if (typeof result.enabled === "boolean") return result.enabled;
  throw new Error(typeof result.error === "string" ? result.error : "keep-awake request failed");
}

/** Whether the app keeps the computer from idle-sleeping while the agent works. */
export async function getKeepAwake(): Promise<boolean> {
  await waitForReady();
  return keepAwakeEnabled(await invoke<{ enabled?: unknown }>("agent_keep_awake_get"));
}

/** Turn keep-awake on/off. Saved to ~/.ezcoder/settings.json and applied live. */
export async function setKeepAwake(enabled: boolean): Promise<boolean> {
  await waitForReady();
  return keepAwakeEnabled(await invoke<{ enabled?: unknown }>("agent_keep_awake_set", { enabled }));
}

export type SubscriptionUsageProvider = "anthropic" | "openai" | "moonshot";

export interface SubscriptionUsageWindow {
  kind: "current" | "weekly";
  label: string;
  usedPercent: number;
  /** Unix epoch milliseconds. */
  resetsAt?: number;
}

export interface SubscriptionUsageProviderSnapshot {
  provider: SubscriptionUsageProvider;
  displayName: string;
  connected: boolean;
  windows: SubscriptionUsageWindow[];
  fetchedAt: number;
  error?: string;
  /** True when the sidecar is replaying its last good snapshot because the
   *  provider's quota endpoint is currently failing (usually a 429). */
  stale?: boolean;
}

/** Fetch OAuth subscription quota. Tokens never leave the sidecar. */
export async function getSubscriptionUsage(
  provider: SubscriptionUsageProvider,
): Promise<SubscriptionUsageProviderSnapshot> {
  await waitForReady();
  return invoke<SubscriptionUsageProviderSnapshot>("agent_usage", { provider });
}

/** One process in a session's tree (`GET /resources`). */
export interface ResourceProcess {
  name: string;
  memoryGb: number;
}

/** One window session's memory: its agent commands, browser and sub-agents. */
export interface ResourceSession {
  id: string;
  project: string;
  cwd: string;
  /** Null when per-process memory can't be read on this machine. */
  memoryGb: number | null;
  processCount: number;
  /** The window that asked. */
  current: boolean;
  /** Heaviest first, at most three. */
  top: ResourceProcess[];
}

export interface ResourcesSnapshot {
  available: boolean;
  machine: { totalGb: number; availableGb: number; availablePercent: number; low: boolean };
  daemon: { pid: number; memoryGb: number };
  currentSessionId: string | null;
  /** Heaviest first. */
  sessions: ResourceSession[];
}

/** Memory per session across every window, plus the machine's free memory. */
export async function getResources(): Promise<ResourcesSnapshot> {
  await waitForReady();
  return invoke<ResourcesSnapshot>("agent_resources");
}

/**
 * One piece of an enhanced prompt. A `text` segment is verbatim prose; a `term`
 * segment is a corrected technical term the model swapped in, carrying the
 * user's `original` phrasing (and an optional `note`) so the UI can teach the
 * difference via a tooltip. Mirrors the sidecar's PromptSegment.
 */
export type PromptSegment =
  { kind: "text"; text: string } | { kind: "term"; text: string; original: string; note?: string };

export interface EnhanceResult {
  /** The plain rewritten prompt — exactly what gets sent to the agent. */
  enhanced: string;
  /** The same prompt split into prose + corrected-term segments for the UI. */
  segments: PromptSegment[];
}

/**
 * Rewrite the current draft into a tighter, terminology-correct prompt using
 * the active model. Throws with a user-facing message on failure (the caller
 * surfaces it via toast).
 */
export async function enhancePrompt(text: string): Promise<EnhanceResult> {
  await waitForReady();
  const result = await invoke<unknown>("agent_enhance_prompt", { text });
  if (
    result &&
    typeof result === "object" &&
    "error" in result &&
    typeof result.error === "string"
  ) {
    throw new Error(result.error);
  }
  // IPC types are not runtime validation: an error payload or empty rewrite must
  // reach the caller's catch, never replace the draft or enter the animation.
  if (
    !result ||
    typeof result !== "object" ||
    "error" in result ||
    !("enhanced" in result) ||
    typeof result.enhanced !== "string" ||
    !result.enhanced.trim() ||
    !("segments" in result) ||
    !Array.isArray(result.segments) ||
    !result.segments.every(isPromptSegment)
  ) {
    throw new Error("Invalid prompt enhancement response");
  }
  return { enhanced: result.enhanced, segments: result.segments };
}

function isPromptSegment(value: unknown): value is PromptSegment {
  return (
    value !== null &&
    typeof value === "object" &&
    "text" in value &&
    typeof value.text === "string" &&
    "kind" in value &&
    (value.kind === "text" ||
      (value.kind === "term" &&
        "original" in value &&
        typeof value.original === "string" &&
        (!("note" in value) || value.note === undefined || typeof value.note === "string")))
  );
}

export async function openUrl(url: string): Promise<void> {
  try {
    await invoke("open_url", { url });
  } catch (e) {
    await logError(`open_url failed: ${String(e)}`);
  }
}

export async function openProjectPath(path: string): Promise<void> {
  let decoded = path;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    // Keep the original string if the model emitted a malformed `%` escape.
  }
  try {
    await invoke("open_project_path", { path: decoded });
  } catch (e) {
    await logError(`open_project_path failed: ${String(e)}`);
  }
}

// ── The user's own commands (`!cmd`) ──────────────────────

export type ShellStart = { ok: true } | { ok: false; error: string };

/**
 * Run a command the user typed as `!cmd` in this window's project. Pass
 * `confirmed` only after the user approved this exact command; otherwise the
 * sidecar refuses with `confirmation_required` unless the project is trusted.
 * Output arrives as `shell_output` / `shell_end` events.
 */
export async function runShellCommand(
  id: string,
  command: string,
  confirmed: boolean,
): Promise<ShellStart> {
  try {
    await waitForReady();
    await invoke("agent_shell_run", { id, command, confirmed });
    return { ok: true };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    if (error !== "confirmation_required") await logError(`agent_shell_run failed: ${error}`);
    return { ok: false, error };
  }
}

/** Stop a running `!cmd` and everything it started. */
export async function cancelShellCommand(id: string): Promise<void> {
  try {
    await invoke("agent_shell_cancel", { id });
  } catch (e) {
    await logError(`agent_shell_cancel failed: ${String(e)}`);
  }
}

/** A `!` picker entry: a command the user ran here, or one that fits the project. */
export interface ShellSuggestion {
  command: string;
  /** Times the user ran it in this project; 0 for a project suggestion. */
  count: number;
  /** Where a never-run suggestion comes from, e.g. "package.json". */
  source?: string;
}

/** The `!` picker's commands for this project, most used first. */
export async function listShellSuggestions(): Promise<ShellSuggestion[]> {
  try {
    await waitForReady();
    const res = await invoke<{ suggestions?: unknown }>("agent_shell_suggestions");
    if (!Array.isArray(res.suggestions)) return [];
    return res.suggestions.flatMap((s): ShellSuggestion[] => {
      if (typeof s !== "object" || s === null) return [];
      const { command, count, source } = s as Record<string, unknown>;
      if (typeof command !== "string" || !command) return [];
      return [
        {
          command,
          count: typeof count === "number" ? count : 0,
          ...(typeof source === "string" ? { source } : {}),
        },
      ];
    });
  } catch (e) {
    await logError(`agent_shell_suggestions failed: ${String(e)}`);
    return [];
  }
}

/** Whether this project runs the user's `!` commands without asking. */
export async function getShellTrust(): Promise<boolean> {
  try {
    await waitForReady();
    const res = await invoke<{ trusted?: unknown }>("agent_shell_trust", { trusted: null });
    return res.trusted === true;
  } catch (e) {
    await logError(`agent_shell_trust failed: ${String(e)}`);
    return false;
  }
}

/** Save whether this project runs the user's `!` commands without asking. */
export async function setShellTrust(trusted: boolean): Promise<boolean> {
  await waitForReady();
  const res = await invoke<{ trusted?: unknown }>("agent_shell_trust", { trusted });
  return res.trusted === true;
}

/**
 * Load a local image a reply points at (`![](/tmp/shot.png)`) as a data URL;
 * the webview can't read disk paths itself. Null when it can't be shown.
 */
export async function readChatImage(path: string): Promise<string | null> {
  let decoded = path;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    // Keep the original string if the model emitted a malformed `%` escape.
  }
  try {
    const res = await invoke<{ mediaType: string; data: string }>("read_chat_image", {
      path: decoded,
    });
    return `data:${res.mediaType};base64,${res.data}`;
  } catch (e) {
    await logError(`read_chat_image failed for ${decoded}: ${String(e)}`);
    return null;
  }
}

/**
 * Open an in-memory chat image (a `data:<type>;base64,...` URL from a paste or
 * attachment) in the default image viewer. It has no file of its own, so the
 * app writes a copy into its cache folder and opens that.
 */
export async function openImageDataUrl(src: string): Promise<void> {
  const match = /^data:([^;,]+);base64,(.+)$/s.exec(src);
  if (!match) {
    await logError("open_image_data skipped: not a base64 data URL");
    return;
  }
  try {
    await invoke("open_image_data", { mediaType: match[1], data: match[2] });
  } catch (e) {
    await logError(`open_image_data failed: ${String(e)}`);
  }
}

/**
 * Save a chat image where the user picks (native save dialog, opened by Rust).
 * Pass the image's file when it has one, so the full-size original is saved
 * rather than the smaller preview. Resolves to the saved path, or null when
 * the dialog was cancelled; throws with a user-facing message on failure.
 */
export async function saveChatImage({
  path,
  src,
  directory,
}: {
  path?: string;
  src?: string;
  directory?: string | null;
}): Promise<string | null> {
  if (path) {
    // Only a `file://` URL is percent-encoded; a plain path may hold a real `%`.
    let resolved = path;
    if (path.startsWith("file://")) {
      try {
        resolved = decodeURIComponent(path);
      } catch {
        // Keep the original string if the model emitted a malformed `%` escape.
      }
    }
    return invoke<string | null>("save_chat_image", { path: resolved, directory });
  }
  const match = src ? /^data:([^;,]+);base64,(.+)$/s.exec(src) : null;
  if (!match) throw new Error("this image has no file or data to save");
  return invoke<string | null>("save_chat_image", {
    mediaType: match[1],
    data: match[2],
    directory,
  });
}

export interface DroppedPathInfo {
  path: string;
  isDir: boolean;
}

export async function getDroppedPathInfo(paths: string[]): Promise<DroppedPathInfo[]> {
  if (paths.length === 0) return [];
  try {
    return await invoke<DroppedPathInfo[]>("dropped_path_info", { paths });
  } catch (e) {
    await logError(`dropped_path_info failed: ${String(e)}`);
    return paths.map((path) => ({ path, isDir: false }));
  }
}

/** A sent non-image attachment, shown by name in the user bubble. */
export interface AttachmentChip {
  kind: "file" | "video";
  name: string;
}

/** A chat-input attachment (image / video / other file) sent with a prompt. */
export interface Attachment {
  kind: "image" | "video" | "file";
  name: string;
  mediaType: string;
  /** base64 with NO data: prefix. */
  data: string;
}

/** Read a natively-dropped (non-directory) file's bytes as base64, since a
 *  native drag-drop only gives us a path — no browser File object. Returns
 *  null (logging) on failure (e.g. permission denied, file too large) so one
 *  bad file in a multi-file drop doesn't block the rest. */
export async function readDroppedFileAttachment(path: string): Promise<Attachment | null> {
  try {
    const res = await invoke<{ name: string; mediaType: string; data: string }>(
      "read_dropped_file_attachment",
      { path },
    );
    const kind: Attachment["kind"] = res.mediaType.startsWith("image/")
      ? "image"
      : res.mediaType.startsWith("video/")
        ? "video"
        : "file";
    return { kind, name: res.name, mediaType: res.mediaType, data: res.data };
  } catch (e) {
    await logError(`read_dropped_file_attachment failed for ${path}: ${String(e)}`);
    return null;
  }
}

/** Display hints for the user bubble this prompt creates — persisted by the
 *  sidecar so a resumed session re-renders the same bubble (Nolan "Sent to EZ
 *  Coder" label, enhancer term highlights). */
export interface PromptMeta {
  nolanSent?: boolean;
  enhancements?: PromptSegment[];
  /** Fired by a `/schedule` timer, not typed — the sidecar uses the short
   *  unattended ask_user deadline for this run. */
  scheduled?: boolean;
  /** Plan feedback from the review box: the sidecar revises the plan back in
   *  read-only plan mode instead of with full write access. */
  planRevision?: boolean;
  /** Sent from the live preview chat: the page and the element picked on it. */
  livePreview?: {
    url: string;
    element: { selector: string; html: string; tag: string; text: string } | null;
  };
}

export async function sendPrompt(
  text: string,
  attachments: Attachment[] = [],
  meta?: PromptMeta,
): Promise<void> {
  await logInfo(
    `prompt: ${text.slice(0, 80)}${attachments.length ? ` (+${attachments.length} att)` : ""}`,
  );
  try {
    await invoke("agent_prompt", { text, attachments, meta: meta ?? null });
  } catch (e) {
    await logError(`agent_prompt failed: ${String(e)}`);
    throw e;
  }
}

export interface CancelResult {
  cancelled: boolean;
  runState: "idle" | "running" | "cancelling";
  drained: string;
}

export interface CancelFailure {
  error: "cancel_failed";
  reason?: "timeout";
  runState?: "running" | "cancelling";
  message?: string;
  drained?: string;
}

export class AgentCancelError extends Error {
  constructor(readonly failure: CancelFailure) {
    super(failure.message ?? `Cancellation failed${failure.reason ? `: ${failure.reason}` : ""}.`);
    this.name = "AgentCancelError";
  }
}

export function parseCancelFailure(error: unknown): CancelFailure {
  if (typeof error === "object" && error !== null && "error" in error) {
    return error as CancelFailure;
  }
  const text = String(error);
  try {
    const parsed = JSON.parse(text) as Partial<CancelFailure>;
    if (parsed.error === "cancel_failed") return parsed as CancelFailure;
  } catch {
    // Tauri/native transport failures are not JSON; normalize below.
  }
  return { error: "cancel_failed", message: text };
}

export async function cancel(): Promise<CancelResult> {
  try {
    return await invoke<CancelResult>("agent_cancel");
  } catch (error) {
    const failure = parseCancelFailure(error);
    await logError(`agent_cancel failed: ${JSON.stringify(failure)}`);
    throw new AgentCancelError(failure);
  }
}

// ── Nolan Grout (mentor agent) ──────────────────────────────────
// Nolan is a second, read-only agent in this window. The user reaches him with
// `@Nolan …`; he reads EZ Coder's transcript and hands back runnable prompts +
// blunt mentorship. His replies stream over the SAME SSE channel as EZ Coder's
// but with `nolan_`-prefixed event types, so the webview routes them to a separate
// magenta bubble:
//   nolan_run_start { text }         — Nolan started thinking
//   nolan_text_delta { text }        — streaming reply text
//   nolan_thinking_delta { text }    — streaming reasoning
//   nolan_tool_call_start/_update/_end — Nolan's read-only tool activity
//   nolan_turn_end { … }            — a turn finished
//   nolan_run_end { cancelled? }     — Nolan finished (or was cancelled)
//   nolan_error { message }          — Nolan failed
//
// Autopilot Nolan (auto-reviewer) is a SEPARATE, non-chatty mode of the same Nolan.
// When autopilot is on, after each EZ Coder run the sidecar silently drives a
// review→prompt→review loop and emits the `autopilot_*` family (no chat bubble,
// no new IPC — cancel reuses agent_cancel). All ride the same generic
// `agent-event` SSE channel:
//   autopilot_review_start {}       — Nolan started an auto-review (spinner)
//   autopilot_prompted { round }    — Nolan fed EZ Coder another prompt (marker)
//   autopilot_done {}               — Nolan gave the all-clear, loop stops
//   autopilot_ignored {}            — nothing worth reviewing, loop stops SILENTLY (no marker)
//   autopilot_human { reason }      — Nolan needs a human decision, loop stops
//   autopilot_capped { rounds }     — round cap hit, loop paused
//   autopilot_plan_accepted {}      — Nolan approved a submitted plan; broadcast
//                                     BEFORE the session_reset that follows so
//                                     the webview can seed the plan-progress
//                                     widget from the still-open plan modal
//   autopilot_error { headline, … } — a review failed (structured, like error)

/** Ask Nolan Grout. Fires the read-only mentor run; reply arrives via `nolan_*`
 *  SSE events. Lazily boots Nolan's session on first use. */
export async function sendNolanPrompt(text: string): Promise<void> {
  await logInfo(`nolan prompt: ${text.slice(0, 80)}`);
  try {
    await waitForReady();
    await invoke("agent_nolan_prompt", { text });
  } catch (e) {
    await logError(`agent_nolan_prompt failed: ${String(e)}`);
    throw e;
  }
}

/** Cancel Nolan's in-flight run (does not touch EZ Coder's run). */
export async function cancelNolan(): Promise<void> {
  try {
    await waitForReady();
    await invoke("agent_nolan_cancel");
  } catch (e) {
    await logError(`agent_nolan_cancel failed: ${String(e)}`);
  }
}

/** Toggle autopilot (auto-review) for this window's project. Persisted
 *  server-side (~/.ezcoder/ezcoder-app.json, keyed by cwd). Returns the new value. */
export async function setAutopilot(enabled: boolean): Promise<boolean> {
  try {
    await waitForReady();
    const res = await invoke<{ autopilot?: boolean }>("agent_autopilot_set", { enabled });
    return res.autopilot ?? enabled;
  } catch (e) {
    await logError(`agent_autopilot_set failed: ${String(e)}`);
    return enabled;
  }
}

/**
 * Accept the pending plan: bakes its `## Steps` into the agent's system prompt
 * so it emits `[DONE:n]` progress markers as it implements each step (which the
 * activity bar's "Plan Steps n/total" widget reads). Call this BEFORE sending
 * the "implement it now" prompt. `planPath` comes from the `plan_exit` event.
 */
/** Accept the pending plan. Rejects when the sidecar refused it (a run still
 *  finishing, or the plan couldn't be activated) — the caller must NOT send
 *  the "implement it now" prompt then. */
export async function acceptPlan(planPath: string | null): Promise<void> {
  try {
    await invoke("agent_accept_plan", { planPath });
  } catch (e) {
    await logError(`agent_accept_plan failed: ${String(e)}`);
    throw e;
  }
}

/** A resumed transcript entry (user or assistant text) for hydration. When
 *  `hook` is set, this user message is an injected self-correction hook prompt
 *  and should render as the short hook notice, not the raw prompt body. */
export interface HistoryEntry {
  role: "user" | "assistant";
  text: string;
  /** Attached image data URLs, reconstructed so they re-render on resume. */
  images?: string[];
  /** Attached files and videos, by name. */
  attachments?: AttachmentChip[];
  hook?: "ideal" | "loop_break" | "regrounding" | null;
  /** True when `text` is a recovered `/name [args]` command invocation, so the
   *  webview renders the short command chip instead of the expanded body. */
  command?: boolean;
  /** True when this user message is a post-compaction summary marker, so the
   *  webview renders the quiet compaction notice instead of the summary body. */
  compacted?: boolean;
  /** Persisted counts for a compacted row's "N → M messages" summary. */
  compactionCounts?: { originalCount: number; newCount: number };
  /** True when this entry is a persisted Nolan Grout (mentor) turn: a `user` row is
   *  the `@Nolan` question, an `assistant` row is Nolan's reply. Rendered in Nolan's
   *  color (user bubble tinted, assistant as a Nolan bubble) on resume. */
  nolan?: boolean;
  /** Present when this entry is a persisted autopilot verdict marker. Rendered
   *  identically to the live `autopilot` item (Nolan-tinted bubble), never as
   *  the raw verdict keyword the model replied with (e.g. `ALL_CLEAR`). */
  autopilot?: {
    phase: "prompted" | "done" | "human" | "capped" | "plan_approved";
    reason?: string;
    body?: string;
    /** Stable seed from persisted marker data so resumed all-clear copy doesn't flicker. */
    copySeed?: string;
  };
  /** True when this user prompt came from a Nolan "Send to EZ Coder" button —
   *  render the shimmering label instead of the prompt body (matches live). */
  nolanSent?: boolean;
  /** Enhancer highlight segments, restored for unedited enhanced sends. */
  enhancements?: PromptSegment[];
  /** Plan-mode entry banner (reason), persisted at plan_enter. */
  plan?: { reason: string };
  /** Task header row (title), persisted at task_start. */
  task?: { title: string };
  /** Error row persisted by the sidecar's broadcastError. `scope` selects the
   *  live headline prefix (nolan_error → "Nolan: ", autopilot_error → "Autopilot: "). */
  error?: ChatErrorData & { scope: string; headline: string };
  /** Webview-copy info row marker (e.g. the video-capability warning). */
  infoKind?: "video_warning";
  /** A command the user ran themselves (`!cmd`), with the saved end of its output. */
  shell?: {
    runId: string;
    command: string;
    cwd: string;
    exitCode: number | null;
    durationMs: number;
    cancelled: boolean;
    output: string;
    truncated: boolean;
    error?: string;
  };
  /** Tool-produced images rendered inline (same as live `images` items),
   *  reconstructed from ImageContent blocks in persisted tool results. */
  toolImages?: Array<{ src: string; path?: string }>;
  /** Sub-agent delegation group (same as live `subagent_group` items). */
  subagentGroup?: Array<{
    agentName?: string;
    status: "done" | "error";
    toolUseCount: number;
  }>;
}

/** Fetch the resumed session's prior messages so the transcript can hydrate. */
export async function listHistory(): Promise<HistoryEntry[]> {
  try {
    const res = await invoke<{ history: HistoryEntry[] }>("agent_history");
    return res.history ?? [];
  } catch (e) {
    await logError(`agent_history failed: ${String(e)}`);
    return [];
  }
}

// ── Transcript export ──────────────────────────────────────

/** Suggested filename for this session's Markdown export, e.g.
 *  `your-chat-2026-07-26-1402.md`. Fetched before the save dialog opens. */
export async function exportTranscriptName(): Promise<string | null> {
  try {
    await waitForReady();
    const res = await invoke<{ filename: string }>("agent_export_transcript", { path: null });
    return res.filename ?? null;
  } catch (e) {
    await logError(`agent_export_transcript(name) failed: ${String(e)}`);
    return null;
  }
}

/** Write this session's Markdown transcript to `path`. Rust does the fetch and
 *  the write, so the transcript itself never crosses the IPC bridge. Throws
 *  with a user-facing message so the caller can surface it in a toast. */
export async function saveTranscript(path: string): Promise<{ path: string; bytes: number }> {
  await waitForReady();
  return invoke<{ path: string; bytes: number }>("agent_export_transcript", { path });
}

// ── Provider auth (login) ──────────────────────────────────
export type AuthMethod = "oauth" | "apikey";

/**
 * One API-key option for a provider that splits auth across multiple distinct
 * endpoints/credentials (currently only Xiaomi: Token Plan vs. API Credits).
 */
export interface ApiKeyVariant {
  /** Storage key in auth.json (distinct from the provider `value`). */
  key: string;
  /** Display label, e.g. "Token Plan" or "API Credits". */
  label: string;
  baseUrl?: string;
}

/** What one auth method bills against and when to pick it. */
export interface AuthMethodGuidance {
  method: AuthMethod;
  /** Button/row label, e.g. "Sign in with Grok". */
  label: string;
  /** What the user spends on this method. */
  billing: string;
  /** When to choose it. */
  when: string;
  /** Prerequisite the user must already have, if any. */
  requires?: string;
}

export interface AuthProvider {
  value: string;
  label: string;
  description: string;
  methods: AuthMethod[];
  apiKeyLabel?: string;
  apiKeyBaseUrl?: string;
  /** The key may point at a compatible gateway instead of the vendor endpoint. */
  allowCustomBaseUrl?: boolean;
  /** Endpoint used when no custom base URL is stored. */
  defaultBaseUrl?: string;
  /** Custom base URL stored with the connected key, if any. */
  currentBaseUrl?: string;
  /** When set, the API-key flow must ask which variant before submitting. */
  apiKeyVariants?: ApiKeyVariant[];
  /** Live connection status from ~/.ezcoder/auth.json. */
  connected: boolean;
  /**
   * Which methods actually hold a credential. Providers supporting both (Kimi,
   * Grok) can have two at once, so `connected` alone cannot say whether the user
   * is on their subscription, their API key, or both.
   */
  connectedMethods: AuthMethod[];
  /**
   * The method a request would use right now: OAuth wins when connected, unless
   * its usage window is exhausted and an API key is configured to cover it.
   */
  activeMethod?: AuthMethod;
  /** Epoch ms until which OAuth is sidelined for spent plan usage, if it is. */
  oauthExhaustedUntil?: number;
  /** How the two methods interact — only set when a provider has both. */
  priorityNote?: string;
  /** Per-method guidance — only set when a provider offers a real choice. */
  methodGuidance?: AuthMethodGuidance[];
}

/**
 * List providers with their supported auth methods + live connection status.
 *
 * Handled NATIVELY in Rust (static list + reads ~/.ezcoder/auth.json directly) so the
 * login hub always renders even when the Node sidecar is slow/crashed — it used
 * to show a blank list, the same failure mode as the project-folder bug. The
 * login ACTIONS (OAuth, key save, logout) still go through the sidecar.
 */
async function readAuthStatus(): Promise<{
  providers?: AuthProvider[];
  localConnected?: boolean;
}> {
  try {
    return await invoke<{ providers?: AuthProvider[]; localConnected?: boolean }>(
      "app_auth_status",
    );
  } catch (e) {
    await logError(`app_auth_status failed: ${String(e)}`);
    return {};
  }
}

export async function authStatus(): Promise<AuthProvider[]> {
  return ((await readAuthStatus()).providers ?? []).map(withModelDescription);
}

/** Ready for onboarding: a cloud login or a reachable local model that can call tools. */
export async function hasModelSource(): Promise<boolean> {
  const status = await readAuthStatus();
  if ((status.providers ?? []).some((p) => p.connected)) return true;
  // A configured endpoint or an advertised /models entry isn't proof of tool
  // capability. Let the sidecar decide, including for newly started Ollama.
  try {
    const eligible = ({ endpoints }: LocalModelsState): boolean =>
      endpoints.some(
        (endpoint) => endpoint.reachable && endpoint.models.some((m) => m.supportsTools),
      );
    return eligible(await getLocalModels()) || eligible(await scanLocalModels());
  } catch {
    return false;
  }
}

/**
 * Store an API key for a provider. Handled NATIVELY in Rust (writes ~/.ezcoder/auth.json
 * directly) so it never depends on the per-window sidecar being up — a fresh
 * user's sidecar may not have booted yet, and a sidecar round-trip would hang.
 * Throws with a user-facing message on error.
 */
export async function authApiKey(
  provider: string,
  key: string,
  variant?: string,
  baseUrl?: string,
): Promise<void> {
  await invoke("app_auth_apikey", { provider, key, variant, baseUrl: baseUrl || undefined });
}

/** Change a connected key's base URL (empty = provider default). Throws the validation message. */
export async function authSetBaseUrl(provider: string, baseUrl: string): Promise<void> {
  await invoke("app_auth_baseurl", { provider, baseUrl: baseUrl.trim() || undefined });
}

export interface OpenRouterCatalogStatus {
  synced: boolean;
  count: number;
  syncedAt?: number;
  baseUrl: string;
  /** Sync only: rows dropped because they can't call tools. */
  skipped?: number;
}

export interface AntigravityStatus {
  /** agy is on the sidecar's PATH. */
  installed: boolean;
  connected: boolean;
  /** Google suspended the account; agy runs are blocked until EZ Coder restarts. */
  suspended?: string;
}

/** Whether agy is installed and connected, and any suspension message. */
export async function antigravityStatus(): Promise<AntigravityStatus> {
  await waitForReady();
  return await invoke<AntigravityStatus>("agent_antigravity_status");
}

/**
 * The OpenRouter model list: "status", "sync" (re-read the key's endpoint
 * `/models`; replaces the built-in list) or "reset" (back to the built-in list).
 */
export async function openRouterCatalog(
  action: "status" | "sync" | "reset",
): Promise<OpenRouterCatalogStatus> {
  await waitForReady();
  return await invoke<OpenRouterCatalogStatus>("agent_openrouter_catalog", { action });
}

/**
 * Begin an OAuth login; progress arrives via subscribe() auth_* events. Unlike
 * the API-key/logout paths (handled natively in Rust), the OAuth flow is proxied
 * through the per-window Node sidecar, so wait for it to come up first — on the
 * login hub the sidecar may still be booting, and invoking early throws the
 * "sidecar not ready" error users hit when clicking Continue.
 */
export async function authOAuthStart(provider: string, attemptId: string): Promise<void> {
  await waitForReady();
  await invoke("agent_auth_oauth_start", { provider, attemptId });
}

/** Submit a pasted OAuth code to this attempt, not a newer login in the same window. */
export async function authOAuthCode(attemptId: string, code: string): Promise<void> {
  await waitForReady();
  await invoke("agent_auth_oauth_code", { attemptId, code });
}

/** Release a pending Anthropic login before allowing the UI to start its replacement. */
export async function authOAuthCancel(attemptId: string): Promise<void> {
  await waitForReady();
  await invoke("agent_auth_oauth_code", { attemptId, cancel: true });
}

/** How the user answered an MCP server's request for input. */
export type McpElicitAction = "accept" | "decline" | "cancel";

/**
 * Answer an MCP server's mid-tool-call request for user input (the `mcp_elicit`
 * SSE event). `content` is the filled form and applies only to `accept`.
 *
 * The MCP tool call — and therefore the whole turn — is blocked until this
 * lands, so every dismissal path must call it. The sidecar only auto-cancels
 * after a multi-minute timeout.
 */
export async function mcpElicit(
  id: string,
  action: McpElicitAction,
  content?: Record<string, unknown>,
): Promise<void> {
  await waitForReady();
  await invoke("agent_mcp_elicit", { id, action, content: content ?? null });
}

export type { AskOption, AskQuestion, AskUserPrompt } from "./ask-user";
export { isAskUserPrompt } from "./ask-user";

/**
 * Answer (or dismiss) an `ask_user` question band. `answers` maps question id
 * to the picked value — or values, for a multi-select.
 *
 * The tool call, and therefore the whole turn, is blocked until this lands, so
 * every dismissal path must call it. The sidecar only auto-cancels after a
 * multi-minute timeout.
 */
export async function answerAskUser(
  id: string,
  action: "answer" | "cancel",
  answers?: Record<string, string | string[]>,
): Promise<void> {
  await waitForReady();
  await invoke("agent_ask_user", { id, action, answers: answers ?? null });
}

/**
 * Disconnect a provider (clear stored credentials). Handled NATIVELY in Rust
 * (removes the provider from ~/.ezcoder/auth.json, including a dual-auth provider's
 * separate OAuth key) so it never depends on the sidecar.
 *
 * `method` disconnects one credential from a provider that holds both; omit it
 * to disconnect the provider entirely.
 */
export async function authLogout(provider: string, method?: AuthMethod): Promise<void> {
  await invoke("app_auth_logout", { provider, method });
}

/** Start a fresh session (clears history) for this window's current project. */
export async function newSession(): Promise<void> {
  try {
    await invoke("agent_new_session");
  } catch (e) {
    await logError(`agent_new_session failed: ${String(e)}`);
    throw e;
  }
}

/** A radio station available to play in this window. */
export interface RadioStation {
  id: string;
  name: string;
  description: string;
  url: string;
}

export interface RadioState {
  stations: RadioStation[];
  /** Currently-playing station id app-wide, or null when paused. */
  current: string | null;
  volume: number;
}

/**
 * Read app-wide radio state (stations, playback, and volume). Waits for the
 * sidecar first: the titlebar button asks on mount, which at launch lands
 * before the daemon is up and would otherwise fail with "daemon not ready".
 */
export async function getRadioState(): Promise<RadioState> {
  try {
    await waitForReady();
    const res = await invoke<RadioState>("agent_radio_state");
    return {
      stations: res.stations ?? [],
      current: res.current ?? null,
      volume: Number.isFinite(res.volume) ? res.volume : 70,
    };
  } catch (e) {
    await logError(`agent_radio_state failed: ${String(e)}`);
    return { stations: [], current: null, volume: 70 };
  }
}

/** Play a station by id, or pause with "off". */
export async function setRadio(station: string): Promise<string | null> {
  const res = await invoke<{ current: string | null }>("agent_radio_set", { station });
  return res.current ?? null;
}

/** Set app-wide radio volume from 0 to 100. */
export async function setRadioVolume(volume: number): Promise<number> {
  const res = await invoke<{ volume: number }>("agent_radio_volume", { volume });
  return Number.isFinite(res.volume) ? res.volume : volume;
}

/** One user message waiting to be injected into the running turn. */
export interface QueuedMessage {
  id: string;
  text: string;
}

/**
 * Cancel one pending queued message by id.
 *
 * Returns the explicit cancellation verdict, or null on transport failure.
 * Queue state is owned exclusively by ordered sidecar events: the HTTP response
 * may arrive after newer enqueue/drain events and must never replace their state.
 */
export async function cancelQueued(id: string): Promise<boolean | null> {
  try {
    const res = await invoke<{ cancelled?: boolean; queued?: QueuedMessage[] }>(
      "agent_cancel_queued",
      { id },
    );
    return res.cancelled === true;
  } catch (e) {
    await logError(`agent_cancel_queued failed: ${String(e)}`);
    return null;
  }
}

/** Outcome of {@link killTask}: the sidecar's status message, or why it failed. */
export type KillTaskResult = { ok: true; message: string | null } | { ok: false; error: string };

/** Stop a background task by id. */
export async function killTask(id: string): Promise<KillTaskResult> {
  try {
    const res = await invoke<{ message?: string }>("agent_kill_task", { id });
    return { ok: true, message: res.message ?? null };
  } catch (e) {
    await logError(`agent_kill_task failed: ${String(e)}`);
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** Result of importing a foreign coding-agent transcript. */
export type ImportTranscriptResult =
  | {
      ok: true;
      sessionId: string;
      sessionPath: string;
      cwd: string;
      format: "claude" | "codex" | "cursor";
      messageCount: number;
      /** Human-readable summary of what the lossy import discarded. */
      dropped: string;
      preview?: string;
    }
  | { ok: false; error: string };

/**
 * Import a Claude Code / Codex / Cursor transcript as a resumable EZ Coder
 * session. Failures come back as `{ ok: false, error }` rather than throwing,
 * so the caller can render the reason directly.
 */
export async function importTranscript(
  path: string,
  cwd?: string,
): Promise<ImportTranscriptResult> {
  try {
    return await invoke<ImportTranscriptResult>("agent_import_transcript", { path, cwd });
  } catch (e) {
    await logError(`agent_import_transcript failed: ${String(e)}`);
    return { ok: false, error: String(e) };
  }
}

/** Best-effort Anthropic prompt-cache prewarm before the user's next turn.
 *  Fire-and-forget; the sidecar gates on provider, history size and cache TTL. */
export async function prewarmCache(): Promise<void> {
  try {
    await invoke("agent_prewarm");
  } catch (e) {
    await logError(`agent_prewarm failed: ${String(e)}`);
  }
}

/** Cycle the reasoning/thinking level to the next supported value (or off). */
export async function cycleThinking(): Promise<ThinkingState | null> {
  try {
    return await invoke<ThinkingState>("agent_cycle_thinking");
  } catch (e) {
    await logError(`agent_cycle_thinking failed: ${String(e)}`);
    return null;
  }
}

/** List workflow (prompt-template) slash commands the agent can run. */
export async function listCommands(): Promise<SlashCommand[]> {
  try {
    const res = await invoke<{ commands: SlashCommand[] }>("agent_commands");
    return res.commands ?? [];
  } catch (e) {
    await logError(`agent_commands failed: ${String(e)}`);
    return [];
  }
}

/**
 * List models available to the logged-in providers, or `null` when the fetch
 * itself failed.
 *
 * The distinction matters: an empty array is a real answer (every provider was
 * disconnected) and must clear the picker, whereas a failed IPC call must leave
 * the previous list alone. Collapsing both to `[]` meant callers had to guard
 * with `length > 0`, which made disconnecting your last provider leave a picker
 * full of models you can no longer authenticate against.
 */
export async function listModels(): Promise<ModelOption[] | null> {
  try {
    const res = await invoke<{ models: ModelOption[] }>("agent_models");
    return res.models ?? [];
  } catch (e) {
    await logError(`agent_models failed: ${String(e)}`);
    return null;
  }
}

/**
 * Switch the active model by id. Returns the new provider/model + thinking
 * state, or `{ error }` when the switch was refused.
 *
 * A refusal is a message worth showing, not just logging: the sidecar
 * deliberately explains *why* ("Ollama isn't running at …", "has no tool
 * calling, so it can't run the agent"), and it arrives in the response body
 * rather than as a thrown IPC error — so unpack it here and let the caller
 * surface it.
 */
export async function switchModel(model: string): Promise<SwitchModelResult | { error: string }> {
  try {
    const res = await invoke<SwitchModelResult & { error?: string }>("agent_switch_model", {
      model,
    });
    if (res.error) {
      await logError(`agent_switch_model refused: ${res.error}`);
      return { error: res.error };
    }
    return res;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    await logError(`agent_switch_model failed: ${message}`);
    return { error: message };
  }
}

/** Narrow a {@link switchModel} result to the refusal case. */
export function isSwitchModelError(
  result: SwitchModelResult | { error: string },
): result is { error: string } {
  return "error" in result;
}

/** Pin Nolan (mentor + autopilot) to a model, or pass null to clear the pin so
 *  he follows EZ Coder's model again. Returns his effective model. */
export async function switchNolanModel(
  model: string | null,
): Promise<SwitchNolanModelResult | null> {
  try {
    return await invoke<SwitchNolanModelResult>("agent_switch_nolan_model", { model });
  } catch (e) {
    await logError(`agent_switch_nolan_model failed: ${String(e)}`);
    return null;
  }
}

/** App settings. `configured` is true only when the user explicitly set a
 * projects root (not the default fallback). */
export interface AppSettings {
  projectsRoot: string;
  configured: boolean;
}

/**
 * Read ezcoder-app settings (projects root folder + whether it was explicitly set).
 *
 * Handled NATIVELY in Rust (reads ~/.ezcoder/ezcoder-app.json directly) so the home
 * screen never depends on the Node sidecar being up — a slow/crashed sidecar on
 * a fresh install used to leave "Your Projects" dimmed and saves timing out.
 */
export async function getSettings(): Promise<AppSettings | null> {
  try {
    return await invoke<AppSettings>("app_settings_get");
  } catch (e) {
    await logError(`app_settings_get failed: ${String(e)}`);
    return null;
  }
}

/**
 * Save ezcoder-app settings. Handled NATIVELY in Rust (writes ~/.ezcoder/ezcoder-app.json
 * directly) — no sidecar round-trip, so saving the project folder works even
 * before/while the sidecar is still booting. Throws on a write error.
 */
export async function saveSettings(projectsRoot: string): Promise<void> {
  await invoke("app_settings_save", { projectsRoot });
}

export interface PermissionsStatus {
  /** False on platforms with nothing to grant (Windows/Linux today) — the
   *  caller should hide the permissions row entirely rather than show a
   *  badge for a permission that doesn't exist. */
  applicable: boolean;
  granted: boolean;
}

/**
 * OS permission needed for sub-agents to run without repeat "Allow" prompts:
 * each subagent call spawns a fresh `eznode` process, and macOS re-triggers
 * its per-folder privacy prompt (Desktop/Documents/Downloads/iCloud) for every
 * newly-spawned binary unless Full Disk Access is granted. Handled NATIVELY in
 * Rust so it works even before the sidecar is up. Falls back to "not
 * applicable" on any failure so the row degrades to hidden, never stuck open.
 */
export async function getPermissionsStatus(): Promise<PermissionsStatus> {
  try {
    return await invoke<PermissionsStatus>("permissions_status");
  } catch (e) {
    await logError(`permissions_status failed: ${String(e)}`);
    return { applicable: false, granted: false };
  }
}

/** Open the OS's permission-grant screen (macOS: System Settings → Privacy &
 *  Security → Full Disk Access). No-op on platforms where it's not applicable. */
export async function openPermissionsSettings(): Promise<void> {
  try {
    await invoke("open_permissions_settings");
  } catch (e) {
    await logError(`open_permissions_settings failed: ${String(e)}`);
  }
}

/**
 * Create a new project folder (lowercase/dashes name) under the configured
 * projects root. Returns the created absolute path. Handled NATIVELY in Rust
 * (no sidecar), so it can't fail with "sidecar not ready". Throws with a
 * user-facing message on invalid name / conflict.
 */
export async function createProject(name: string): Promise<string> {
  const res = await invoke<{ path: string }>("app_create_project", { name });
  return res.path;
}

/** Another window already working in a project directory. */
export interface ProjectWindowConflict {
  label: string;
  title: string;
}

/**
 * Windows other than this one already bound to `cwd`. Empty means the project
 * is free to open directly. Two agents sharing one working tree overwrite each
 * other's edits, so the picker uses this to offer an isolated worktree first.
 */
export async function projectOpenWindows(cwd: string): Promise<ProjectWindowConflict[]> {
  try {
    return await invoke<ProjectWindowConflict[]>("project_open_windows", { cwd });
  } catch (e) {
    // Never block opening a project because the check itself failed.
    await logError(`project_open_windows failed: ${String(e)}`);
    return [];
  }
}

/** What the daemon did to make a new copy usable after checking it out. */
export interface WorktreeSetup {
  /** Ignored config files (`.env`, `.npmrc`…) copied from the main checkout. */
  carried: string[];
  /** Each install command attempted, with why it failed when it did. */
  installs: { command: string; ok: boolean; message?: string }[];
  /** Everything attempted worked. */
  ok: boolean;
}

export interface CreatedWorktree {
  path: string;
  branch: string;
  baseRef: string;
  setup: WorktreeSetup;
}

/**
 * Create an isolated git worktree off `cwd`'s repo, then make it usable: local
 * config carried across and dependencies installed. Uncommitted work in the
 * main checkout is fine — the copy forks from the last commit and the main tree
 * is left untouched.
 *
 * Slow by nature, because it waits for that install. Rejects with a
 * user-readable message when the folder is not a git repo, which is the user's
 * to resolve, so the text is shown as-is. A failed install is NOT a rejection:
 * it comes back under `setup`, since the copy itself is fine.
 */
export async function createWorktree(cwd: string, branch?: string): Promise<CreatedWorktree> {
  return await invoke<CreatedWorktree>("create_worktree", { cwd, branch: branch ?? null });
}

/** One managed copy of a repo, with everything needed to decide its fate. */
export interface WorktreeStatus {
  path: string;
  branch: string | null;
  baseRef: string | null;
  dirtyFiles: number;
  commitsAhead: number;
  merged: boolean;
  busy: boolean;
  /** Made by ezcoder in its own copies folder (vs. by hand or another tool). */
  managed: boolean;
  /** Git still lists it but the folder is already gone. */
  missing: boolean;
  /** Removing it could lose unsaved files or unmerged commits. */
  holdsWork: boolean;
  reclaimable: boolean;
  /** Plain-language reasons it cannot be cleaned up. Empty when it can. */
  blockedBy: string[];
}

/**
 * Every managed copy of `cwd`'s repo. `busyPaths` are directories other windows
 * hold, so a copy in use is never offered for cleanup.
 *
 * Returns empty rather than throwing: this feeds a supplementary list in the
 * picker, and a project that is not a git repo simply has no copies.
 */
export async function listWorktrees(
  cwd: string,
  busyPaths: string[] = [],
): Promise<WorktreeStatus[]> {
  try {
    const res = await invoke<{ worktrees: WorktreeStatus[] }>("list_worktrees", {
      cwd,
      busyPaths,
    });
    return res.worktrees ?? [];
  } catch (e) {
    await logError(`list_worktrees failed: ${String(e)}`);
    return [];
  }
}

export interface WorktreeRelease {
  existed: boolean;
  freed: boolean;
  branchDeleted: boolean;
  reason?: string;
}

/**
 * Remove one copy. Rejects with the daemon's own wording when the copy still
 * holds work and `force` was not given — that text tells the user what they
 * would lose, so it is shown as written.
 */
export async function removeWorktree(
  cwd: string,
  path: string,
  force = false,
): Promise<WorktreeRelease> {
  return await invoke<WorktreeRelease>("remove_worktree", { cwd, path, force });
}

/**
 * Discover known projects (ezcoder + Claude Code + Codex), most recent first.
 * Throws on failure, so a failed load is never mistaken for "no projects".
 */
export async function listProjects(): Promise<DiscoveredProject[]> {
  return (await listProjectDiscovery()).projects;
}

export async function listProjectDiscovery(): Promise<{
  projects: DiscoveredProject[];
  unreadableRoots: string[];
}> {
  try {
    await waitForReady();
    const res = await invoke<{ projects: DiscoveredProject[]; unreadableRoots?: string[] }>(
      "agent_projects",
    );
    return { projects: res.projects, unreadableRoots: res.unreadableRoots ?? [] };
  } catch (e) {
    await logError(`agent_projects failed: ${String(e)}`);
    throw e;
  }
}

/** The goal a window is coordinating, as reported by the sidecar's /state. */
export interface GoalStateInfo {
  id: string;
  name: string;
  /** True until the coordinator's automatic first reply has started. */
  needsKickoff: boolean;
  /** Briefing until the user starts the goal; active once the work begins. */
  phase: "briefing" | "active";
  /** Paused by the user: it doesn't carry on by itself until resumed. */
  paused?: boolean;
  /** Started, not paused, and cut off mid-work (the app closed): carry it on. */
  needsResume?: boolean;
  /** The user's standing instructions for the goal. */
  instructions?: string;
  /** The goal's attached folders and files. */
  context?: GoalContextItem[];
  /** The workers' ("critters'") pinned model; null: they follow EZ Goals' model. */
  critterModel?: string | null;
}

/** One attached context item; kind comes from the filesystem. */
export interface GoalContextItem {
  path: string;
  kind: "folder" | "file";
}

/** Mirrors ezcoder `app-sidecar/goal-routes.ts` GoalSummary. */
export interface GoalSummary {
  id: string;
  name: string;
  goal: string;
  context: GoalContextItem[];
  /** The goal's folder: the coordinator session's cwd. */
  path: string;
  createdAt: string;
  lastActiveMs: number;
  lastActiveDisplay: string;
  /** Newest session to resume; null starts the coordinator fresh. */
  latestSessionPath: string | null;
  /**
   * Where the goal stands: briefing (not started), running (working right
   * now), paused (by the user), interrupted (cut off mid-work: the app closed
   * or it was stopped), or idle (started, not working). Absent from an older
   * sidecar: treat as idle.
   */
  status?: "briefing" | "running" | "paused" | "interrupted" | "idle";
  /** Runs of this goal that live on other machines (GL4); absent when none. */
  hosted?: HostedGoalRun[];
}

/** Every Goal, most recently active first. */
export async function listGoals(): Promise<GoalSummary[]> {
  try {
    const res = await invoke<{ goals: GoalSummary[] }>("agent_goals");
    return res.goals ?? [];
  } catch (e) {
    await logError(`agent_goals failed: ${String(e)}`);
    throw e;
  }
}

/** Create a Goal. Context entries are absolute folder or file paths. */
export async function createGoal(input: {
  name: string;
  goal: string;
  context: string[];
  instructions?: string;
}): Promise<GoalSummary> {
  const res = await invoke<{ goal: GoalSummary }>("agent_create_goal", {
    ...input,
    instructions: input.instructions || null,
  });
  return res.goal;
}

/**
 * Change this window's goal: its attached folders/files and/or its standing
 * instructions (an empty string clears them). EZ Goals picks the change up
 * in the goal's next session. Refused while the goal is working.
 */
export async function updateGoal(change: {
  context?: string[];
  instructions?: string;
}): Promise<{ context: GoalContextItem[]; instructions: string }> {
  await waitForReady();
  return invoke("agent_update_goal", {
    context: change.context ?? null,
    instructions: change.instructions ?? null,
  });
}

/** Pause this window's goal: it stays put, even across restarts, until resumed. */
export async function pauseGoal(): Promise<void> {
  await waitForReady();
  await invoke("agent_goal_pause");
}

/**
 * Carry this window's goal on after a pause, or after the app closed while it
 * was working. Safe to call any time: returns false when there's nothing to do.
 */
export async function resumeGoal(): Promise<boolean> {
  await waitForReady();
  const res = await invoke<{ resumed?: boolean }>("agent_goal_resume");
  return res.resumed === true;
}

/**
 * Pin the model this goal's workers run on, or clear it (null) so they follow
 * EZ Goals. Applies to the next worker started. Returns the effective pick.
 */
export async function setCritterModel(
  model: string | null,
): Promise<{ critterModel: string | null }> {
  return invoke<{ critterModel: string | null }>("agent_set_critter_model", { model });
}

/** Delete a Goal: its folder and coordinator sessions. Attached context is untouched. */
export async function deleteGoal(id: string): Promise<void> {
  await invoke("agent_delete_goal", { id });
}

/**
 * Start the coordinator's automatic first reply for this window's goal. Safe to
 * call repeatedly: the sidecar starts it at most once per goal.
 */
export async function kickoffGoal(): Promise<boolean> {
  await waitForReady();
  const res = await invoke<{ started?: boolean }>("agent_goal_kickoff");
  return res.started === true;
}

/**
 * Hide a project from the picker, or restore it with `hidden: false`. Keyed by
 * path so a dismissed scratch directory stays gone even though its sessions
 * keep turning up in every scan.
 */
export async function setProjectHidden(projectPath: string, hidden: boolean): Promise<void> {
  await waitForReady();
  await invoke("agent_set_project_hidden", { path: projectPath, hidden });
}

/** A project file surfaced in the chat input's `@` picker. */
export interface FileHit {
  /** Project-relative POSIX path, e.g. "src/App.tsx". */
  path: string;
  /** File name only, e.g. "App.tsx". */
  name: string;
}

/**
 * Search the current project's files for the `@` mention picker. An empty
 * `query` returns the most-recently-modified files; a query returns fuzzy
 * matches. Honors .gitignore and skips node_modules/.git. Capped sidecar-side.
 */
export async function searchFiles(query: string): Promise<FileHit[]> {
  try {
    const res = await invoke<{ files: FileHit[] }>("agent_files", { query });
    return res.files ?? [];
  } catch (e) {
    await logError(`agent_files failed: ${String(e)}`);
    return [];
  }
}

/**
 * List the latest sessions for a project, one chat agent, every chat agent
 * (`"all"`), or EZ Motion (`"motion"`). Throws on failure, so a failed load
 * is never mistaken for "no sessions".
 */
export async function listSessions(
  cwd: string,
  chatAgent?: ChatAgentId | "all" | "motion",
): Promise<RecentSession[]> {
  try {
    const res = await invoke<{ sessions: RecentSession[] }>("agent_sessions", {
      cwd,
      chatAgent: chatAgent ?? null,
    });
    return res.sessions ?? [];
  } catch (e) {
    await logError(`agent_sessions failed: ${String(e)}`);
    throw e;
  }
}

/**
 * Re-point this window's agent at a workspace: respawns the sidecar at `cwd`,
 * optionally resuming `sessionPath`. The caller re-runs the ready flow after.
 */
export async function selectWorkspace(
  mode: WorkspaceMode,
  cwd: string,
  sessionPath?: string,
  chatAgent: ChatAgentId = "general",
): Promise<void> {
  await invoke("select_project", {
    mode,
    chatAgent,
    cwd,
    sessionPath: sessionPath ?? null,
  });
}

/** Re-point this window at a coding project. */
export async function selectProject(cwd: string, sessionPath?: string): Promise<void> {
  await selectWorkspace("code", cwd, sessionPath);
}

/** The active project/session Rust can restore into this webview. */
export interface RestoreTarget {
  target?: GeminiTarget;
  mode: WorkspaceMode;
  chatAgent?: ChatAgentId;
  cwd: string;
  sessionPath: string | null;
}

/**
 * Return THIS window's active workspace target so the webview can skip Home and
 * hydrate its existing daemon session. Rust retains the target for the window's
 * lifetime, allowing repeated calls after React or WebKit content-process reloads.
 * Returns null only while this is a fresh picker-only window.
 */
export async function restoreTarget(): Promise<RestoreTarget | null> {
  try {
    return await invoke<RestoreTarget | null>("window_restore_target");
  } catch (e) {
    await logError(`window_restore_target failed: ${String(e)}`);
    return null;
  }
}

// ── Close guard ─────────────────────────────────────────────────────────────

/** Rust asking this window to confirm a quit or close that would stop agents. */
export interface CloseGuardPrompt {
  id: number;
  kind: "quit" | "window";
  count: number;
  titles: string[];
}

export async function onCloseGuard(cb: (prompt: CloseGuardPrompt) => void): Promise<() => void> {
  return await appWindow.listen<CloseGuardPrompt>("close-guard", (e) => cb(e.payload));
}

/** True when this window should show the prompt; false when it's stale or shown natively. */
export async function ackCloseGuard(id: number): Promise<boolean> {
  try {
    return await invoke<boolean>("close_guard_ack", { id });
  } catch (e) {
    await logError(`close_guard_ack failed: ${String(e)}`);
    return false;
  }
}

export async function answerCloseGuard(id: number, confirm: boolean): Promise<void> {
  try {
    await invoke("close_guard_answer", { id, confirm });
  } catch (e) {
    await logError(`close_guard_answer failed: ${String(e)}`);
  }
}

/** Held ⌘Q filled its bar: quit now. */
export async function quitApp(): Promise<void> {
  await invoke("quit_app");
}

/** How many agents quitting would stop; 0 when unknown. */
export async function runningAgentCount(): Promise<number> {
  try {
    return await invoke<number>("running_agent_count");
  } catch (e) {
    await logError(`running_agent_count failed: ${String(e)}`);
    return 0;
  }
}

/** Window bookkeeping is native; it can run while the sidecar starts. */
export async function reportWindowSession(report: {
  mode: WorkspaceMode | "goal";
  cwd: string | null;
  sessionPath: string | null;
  title: string | null;
  status: "run" | "idle";
  open: boolean;
}): Promise<void> {
  try {
    await invoke("report_window_session", { report });
  } catch (e) {
    await logError(`report_window_session failed: ${String(e)}`);
  }
}

/** Reveal windows opened hidden by the native shell after their first React commit. */
export async function revealWindow(): Promise<void> {
  try {
    await invoke("reveal_window");
  } catch (e) {
    await logError(`reveal_window failed: ${String(e)}`);
  }
}

/** Return the saved user-defined title for this window, if one exists. */
export async function getWindowCustomTitle(): Promise<string | null> {
  return await invoke<string | null>("window_title_get");
}

/** Persist this window's title. Null (or blank) restores the project-name default. */
export async function saveWindowCustomTitle(title: string | null): Promise<string | null> {
  return await invoke<string | null>("window_title_set", { title });
}

/**
 * Open enough new project windows (each with its own agent) to reach `count`
 * total, then tile the visible page into a grid filling the screen work area.
 *
 * At most 6 windows are on screen at once. A larger `count` (e.g. 12) puts the
 * surplus on later pages — hidden, but with their agents running. Use
 * {@link showPage} to switch.
 */
export async function setupWindows(count: number): Promise<void> {
  try {
    await invoke("setup_windows", { count });
  } catch (e) {
    await logError(`setup_windows failed: ${String(e)}`);
    throw e;
  }
}

/** Which page of windows is on screen, and how many pages exist. */
export interface WindowPages {
  /** 1-based page currently visible. */
  current: number;
  /** Total pages (always >= 1). More than 1 means windows are hidden. */
  pages: number;
}

/**
 * Show page `page` (1-based): hide every other page's windows, show this
 * page's, and re-tile. Out-of-range pages are a no-op, so a `Cmd+3` on a
 * two-page workspace does nothing.
 */
export async function showPage(page: number): Promise<void> {
  try {
    await invoke("show_page", { page });
  } catch (e) {
    await logError(`show_page failed: ${String(e)}`);
  }
}

/** Read the current page + page count. Falls back to a single page on error. */
export async function windowPages(): Promise<WindowPages> {
  try {
    return await invoke<WindowPages>("window_pages");
  } catch (e) {
    await logError(`window_pages failed: ${String(e)}`);
    return { current: 1, pages: 1 };
  }
}

/** Open the dedicated, screen-centered "What's new" window (or refocus it if it's
 *  already open). `hype` is the one-time post-update show (the main window's
 *  WhatsNewModal trigger); `calm` is the home screen's "What's new" button. */
export async function openWhatsNewWindow(mode: "hype" | "calm"): Promise<void> {
  try {
    await invoke("open_whatsnew_window", { mode });
  } catch (e) {
    await logError(`open_whatsnew_window failed: ${String(e)}`);
    throw e;
  }
}

// ── macOS menu-bar tray ────────────────────────────────────────────────────

/** An action picked from the macOS menu-bar menu. */
export type TrayIntent =
  "update" | "play" | "new-chat" | "new-code" | "new-goal" | "new-motion" | "remote" | "settings";

/**
 * Subscribe THIS window to tray actions routed to it. Returns an unlisten fn.
 * Used when the tray reuses an already-open window.
 */
export async function onTrayIntent(cb: (intent: TrayIntent) => void): Promise<() => void> {
  return await appWindow.listen<TrayIntent>("tray-intent", (e) => cb(e.payload));
}

/**
 * Claim (once) the tray action THIS window was opened for, or null when the user
 * opened it themselves. A window built by the tray isn't listening yet when the
 * menu is clicked, so Rust parks the intent and the webview claims it on mount.
 */
export async function takeTrayIntent(): Promise<TrayIntent | null> {
  try {
    return await invoke<TrayIntent | null>("window_tray_intent");
  } catch (e) {
    await logError(`window_tray_intent failed: ${String(e)}`);
    return null;
  }
}

/**
 * Tell the tray whether an app update is pending, so "Update now" appears in the
 * menu-bar menu (and disappears again when up to date). `null` = up to date.
 */
export async function setUpdateAvailable(version: string | null): Promise<void> {
  try {
    await invoke("set_update_available", { version });
  } catch (e) {
    await logError(`set_update_available failed: ${String(e)}`);
  }
}

/**
 * Tell the tray whether Remote (the Telegram serve loop) is running, so its menu
 * item reads "Remote" or "Remote · Turn off".
 */
export async function setRemoteActive(active: boolean): Promise<void> {
  try {
    await invoke("set_remote_active", { active });
  } catch (e) {
    await logError(`set_remote_active failed: ${String(e)}`);
  }
}

/** Open a single new project window (Cmd/Ctrl+N). Never re-tiles existing ones. */
export async function newWindow(): Promise<void> {
  try {
    await invoke("new_window");
  } catch (e) {
    await logError(`new_window failed: ${String(e)}`);
    throw e;
  }
}

/**
 * Cycle keyboard focus by `offset` positions (wraps around) through windows in
 * reading order. +1 = forward (Cmd/Ctrl+`), -1 = backward (Cmd/Ctrl+Shift+`).
 * No-op when ≤1 window is open.
 */
export async function focusWindowByOffset(offset: number): Promise<void> {
  try {
    await invoke("focus_window_by_offset", { offset });
  } catch (e) {
    await logError(`focus_window_by_offset failed: ${String(e)}`);
  }
}

/** Re-tile every open window into a clean grid (no create/destroy). */
export async function arrangeAllWindows(): Promise<void> {
  try {
    await invoke("arrange_all");
  } catch (e) {
    await logError(`arrange_all failed: ${String(e)}`);
  }
}

/** A connected display, as reported by Rust's `list_monitors`. */
export interface MonitorInfo {
  /** Stable matching/persistence key (the display's physical position). */
  name: string;
  /** Human-readable label for the picker (e.g. "Primary", "Left"). */
  label: string;
  width: number;
  height: number;
  x: number;
  y: number;
  primary: boolean;
  /** The laptop's own panel (macOS only; always false elsewhere). */
  builtin: boolean;
  selected: boolean;
}

/**
 * Enumerate the connected displays so the window-layout menu can offer a "tile
 * onto this monitor" picker. `selected` echoes the saved targetMonitor, or null
 * (auto = external display first) when none is saved or it is disconnected. Handled natively in Rust — no sidecar.
 */
export async function listMonitors(): Promise<{
  monitors: MonitorInfo[];
  selected: string | null;
}> {
  try {
    return await invoke<{ monitors: MonitorInfo[]; selected: string | null }>("list_monitors");
  } catch (e) {
    await logError(`list_monitors failed: ${String(e)}`);
    return { monitors: [], selected: null };
  }
}

/**
 * Persist which display the window tiler fills. Pass `null` to clear (auto =
 * external display first, laptop panel last). Merges into ezcoder-app.json (projects root preserved). Native Rust.
 */
export async function setTargetMonitor(monitor: string | null): Promise<void> {
  await invoke("app_set_target_monitor", { monitor });
}

/**
 * Payload of the `window-order` broadcast: window labels in reading order
 * (rows top→bottom, left→right within a row) and the label of the
 * currently-focused window (or null).
 */
export interface WindowOrderEvent {
  order: string[];
  focused: string | null;
}

/** Subscribe THIS window to reading-order broadcasts. Returns an unlisten fn. */
export async function onWindowOrder(cb: (e: WindowOrderEvent) => void): Promise<() => void> {
  const un = await appWindow.listen<WindowOrderEvent>("window-order", (e) => cb(e.payload));
  return un;
}

// ── Local models (Ollama + user-added endpoints) ───────────

/** One model as reported by a local server, with its probed capabilities. */
export interface LocalModelRow {
  /** Full registry id (`local/<endpoint>/<rawId>`) — what `switchModel` takes. */
  id: string;
  /** Id on the wire, as the server names it. */
  rawId: string;
  contextWindow: number;
  contextWindowKnown: boolean;
  supportsTools: boolean;
  supportsImages: boolean;
  supportsThinking: boolean;
  /** LM Studio only: whether the model is currently loaded in memory. */
  loaded?: boolean;
}

export interface LocalEndpointRow {
  id: string;
  label: string;
  baseUrl: string;
  kind: "ollama" | "lmstudio" | "llamacpp" | "vllm" | "custom";
  /** User-added endpoints can be removed; built-in ones can't. */
  custom: boolean;
  /** Context window the user pinned for this endpoint, when set. */
  contextLength?: number;
  reachable: boolean;
  /** Why it's unreachable, e.g. "Not running at http://127.0.0.1:11434/v1". */
  reason?: string;
  models: LocalModelRow[];
}

export interface LocalModelsState {
  activeModel?: string;
  endpoints: LocalEndpointRow[];
}

/**
 * The Rust proxies pass the sidecar's response body through verbatim, so a
 * validation failure arrives as `{ error }` with no thrown exception. Turn it
 * into a real error here — once — so every caller can just try/catch.
 */
function unwrapLocalState(res: LocalModelsState & { error?: string }): LocalModelsState {
  if (res.error) throw new Error(res.error);
  return { activeModel: res.activeModel, endpoints: res.endpoints ?? [] };
}

/** Last scan's endpoints + models. Cheap — does not probe. Throws on failure. */
export async function getLocalModels(): Promise<LocalModelsState> {
  try {
    await waitForReady();
    const res = await invoke<LocalModelsState>("agent_local");
    return unwrapLocalState(res);
  } catch (e) {
    await logError(`agent_local failed: ${String(e)}`);
    throw e;
  }
}

/** Re-probe every local endpoint. Throws with a user-facing message on failure. */
export async function scanLocalModels(): Promise<LocalModelsState> {
  await waitForReady();
  const res = await invoke<LocalModelsState>("agent_local_scan");
  return unwrapLocalState(res);
}

/** Add a custom endpoint, then re-scan. Throws the validation message on a bad URL. */
export async function addLocalEndpoint(
  baseUrl: string,
  label?: string,
  apiKey?: string,
  contextLength?: number,
): Promise<LocalModelsState> {
  await waitForReady();
  const res = await invoke<LocalModelsState>("agent_local_endpoint_add", {
    baseUrl,
    label: label ?? null,
    apiKey: apiKey ?? null,
    contextLength: contextLength ?? null,
  });
  return unwrapLocalState(res);
}

/** Remove a custom endpoint (and its stored credential), then re-scan. */
export async function removeLocalEndpoint(id: string): Promise<LocalModelsState> {
  await waitForReady();
  const res = await invoke<LocalModelsState>("agent_local_endpoint_remove", { id });
  return unwrapLocalState(res);
}

// ── Hugging Face search & pull ("Add from Hugging Face" modal) ───

/** One Hub repo in the search dropdown. */
export interface HfSearchResult {
  id: string;
  downloads: number;
  likes: number;
  updatedAt: string | null;
}

/** Live state of the one `ollama pull` the sidecar runs at a time. */
export interface HfPullState {
  repo: string;
  /** Full local model id once pulled, e.g. `hf.co/org/repo:Q4_K_M`. */
  model: string;
  tag: string | null;
  file: string;
  sizeBytes: number;
  phase: "preparing" | "downloading" | "verifying" | "success" | "error";
  percent: number;
  detail?: string;
  error?: string;
}

/** Progress event for the active pull; same shape as `HfPullState`. */
export interface HfPullEvent extends SidecarEvent {
  type: "hf_pull";
  data: HfPullState;
}

export function isHfPullEvent(event: SidecarEvent): event is HfPullEvent {
  return (
    event.type === "hf_pull" &&
    typeof event.data === "object" &&
    event.data !== null &&
    typeof (event.data as { repo?: unknown }).repo === "string" &&
    typeof (event.data as { phase?: unknown }).phase === "string"
  );
}

/** Search Hugging Face for GGUF repos Ollama can pull. Throws on network failure. */
export async function hfSearch(query: string): Promise<HfSearchResult[]> {
  await waitForReady();
  const res = await invoke<{ models?: HfSearchResult[] }>("agent_hf_search", { query });
  return res.models ?? [];
}

/** Start pulling `repo` via Ollama; progress arrives as `hf_pull` events. */
export async function hfPull(repo: string): Promise<HfPullState> {
  await waitForReady();
  return invoke<HfPullState>("agent_hf_pull", { repo });
}

/** Current (or last finished) pull state; null when none ever ran. */
export async function hfPullStatus(): Promise<HfPullState | null> {
  try {
    await waitForReady();
    const res = await invoke<{ active?: HfPullState | null }>("agent_hf_pull_status");
    return res.active ?? null;
  } catch {
    return null;
  }
}

/** Cancel the running pull (no-op when none). Partial bytes are kept by Ollama. */
export async function hfPullCancel(): Promise<void> {
  await waitForReady();
  try {
    await invoke("agent_hf_pull_cancel");
  } catch (e) {
    await logError(`agent_hf_pull_cancel failed: ${String(e)}`);
  }
}

// ── Telegram serve (remote control via Telegram) ───────────

/** Telegram config status. `configured` is false until a bot token + user id
 *  are saved; `tokenPreview` is a masked hint (never the real token). */
export interface TelegramStatus {
  configured: boolean;
  userId?: number;
  tokenPreview?: string;
}

/** Read the saved Telegram config status (masked). */
export async function getTelegramStatus(): Promise<TelegramStatus> {
  try {
    return await invoke<TelegramStatus>("agent_telegram_get");
  } catch (e) {
    await logError(`agent_telegram_get failed: ${String(e)}`);
    return { configured: false };
  }
}

/**
 * Save Telegram config. Leave `botToken` blank to keep the existing token. The
 * sidecar verifies the token via getMe; throws with a user-facing message on
 * rejection.
 */
export async function saveTelegramConfig(botToken: string, userId: string): Promise<void> {
  await waitForReady();
  await invoke("agent_telegram_save", { botToken, userId });
}

export interface ServeStatus {
  running: boolean;
  configured: boolean;
}

/** Read whether the Telegram serve loop is running + whether it's configured. */
export async function getServeStatus(): Promise<ServeStatus> {
  try {
    return await invoke<ServeStatus>("agent_serve_status");
  } catch (e) {
    await logError(`agent_serve_status failed: ${String(e)}`);
    return { running: false, configured: false };
  }
}

/** Start the Telegram serve loop. Throws with a user-facing message on failure. */
export async function startServe(): Promise<void> {
  await waitForReady();
  await invoke("agent_serve_start");
}

/** Stop the Telegram serve loop. */
export async function stopServe(): Promise<void> {
  await waitForReady();
  await invoke("agent_serve_stop");
}

// ── Agent Steroids (local code corpus) ────────────────────────

export interface SteroidsStatus {
  installed: boolean;
  /** Installed, runs, and the corpus holds at least one repo. */
  connected: boolean;
  version?: string;
  repos?: number;
  documents?: number;
  /** Corpus size on disk as the CLI prints it, e.g. "2.0GB". */
  diskSize?: string;
  path?: string;
  error?: string;
}

/** Probe the `steroids` CLI. Never throws — an unreachable sidecar reads as "not installed". */
export async function getSteroidsStatus(): Promise<SteroidsStatus> {
  try {
    await waitForReady();
    return await invoke<SteroidsStatus>("agent_steroids_status");
  } catch (e) {
    await logError(`agent_steroids_status failed: ${String(e)}`);
    return { installed: false, connected: false };
  }
}

/** Download + verify + install the `steroids` binary. Throws with a user-facing message. */
export async function installSteroids(): Promise<SteroidsStatus> {
  await waitForReady();
  return await invoke<SteroidsStatus>("agent_steroids_install");
}

/** Fires after an install completes in ANY window. */
export function onSteroidsChange(cb: (status: SteroidsStatus) => void): () => void {
  return subscribe((e) => {
    if (e.type === "steroids_change") cb(e.data as SteroidsStatus);
  });
}

// ── MCP server management (mirrors `ezcoder mcp`) ────────────

/** One configured MCP server joined with its live connection status. */
export interface McpServerRow {
  name: string;
  scope: "global" | "project";
  ok: boolean;
  toolCount: number;
  error?: string;
  /** "http" for http/sse transports, "stdio" for spawned processes. */
  kind: "stdio" | "http";
  /** Transport summary for display (URL or command+args). */
  summary: string;
  /** True when the server returned 401 and needs an interactive OAuth login. */
  requiresAuth?: boolean;
}

/** Outcome of adding an MCP server from a pasted command line. */
export interface AddMcpResult {
  ok: boolean;
  name: string;
  /** Whether the probe connection succeeded (the config is saved regardless). */
  connected: boolean;
  toolCount: number;
  error?: string;
  /** True when the server needs an interactive OAuth login before it connects. */
  requiresAuth?: boolean;
}

/** List configured MCP servers with live connection status + tool counts.
 *  `cwd` scopes the project servers to a specific project path (global servers
 *  always show); omit for the window's current project. Throws on failure. */
export async function listMcpServers(cwd?: string): Promise<McpServerRow[]> {
  try {
    await waitForReady();
    const res = await invoke<{ servers: McpServerRow[] }>("agent_mcp_list", {
      cwd: cwd ?? null,
    });
    return res.servers ?? [];
  } catch (e) {
    await logError(`agent_mcp_list failed: ${String(e)}`);
    throw e;
  }
}

/** Add an MCP server from a pasted `claude mcp add …` line. `cwd` is required
 *  for project scope (the target project path). Throws with a user-facing
 *  message on parse/save failure. */
export async function addMcpServer(
  line: string,
  scope: "global" | "project",
  cwd?: string,
): Promise<AddMcpResult> {
  await waitForReady();
  return invoke<AddMcpResult>("agent_mcp_add", { line, scope, cwd: cwd ?? null });
}

/** Begin an interactive OAuth login for a remote (HTTP) MCP server. Returns
 *  immediately; progress + outcome arrive via subscribe() `mcp_auth_*` events.
 *  `cwd` is required for project scope. Throws a user-facing message on failure
 *  to start (e.g. not an HTTP server, server not found). */
export async function loginMcpServer(
  name: string,
  scope: "global" | "project",
  cwd?: string,
): Promise<void> {
  await waitForReady();
  await invoke("agent_mcp_login", { name, scope, cwd: cwd ?? null });
}

/** Remove an MCP server by name. `cwd` is required for project scope. Returns
 *  whether it existed. */
export async function removeMcpServer(
  name: string,
  scope: "global" | "project",
  cwd?: string,
): Promise<{ removed: boolean }> {
  try {
    await waitForReady();
    return await invoke<{ removed: boolean }>("agent_mcp_remove", {
      name,
      scope,
      cwd: cwd ?? null,
    });
  } catch (e) {
    await logError(`agent_mcp_remove failed: ${String(e)}`);
    return { removed: false };
  }
}

// Single Tauri listener for the whole app, fanned out to local subscribers.
// Registering the OS-level listener once at module scope (not per React mount)
// eliminates the StrictMode/HMR double-mount race where two async `listen()`
// calls leave two live listeners updating two independent state trees.
const localSubscribers = new Set<(e: SidecarEvent) => void>();
let tauriListenerStarted = false;

function ensureTauriListener(): void {
  if (tauriListenerStarted) return;
  tauriListenerStarted = true;
  void appWindow.listen<SidecarEvent>("agent-event", (e) => {
    for (const fn of localSubscribers) fn(e.payload);
  });
}

/**
 * Subscribe to forwarded agent events. Synchronous add/remove against the local
 * fan-out — no async cleanup window, so exactly one render tree sees events.
 */
/** This window's live preview: the running web app in the browser, with the chat on it. */
export interface LivePreviewStatus {
  running: boolean;
  /** The link to open in the browser. */
  url: string | null;
  /** The dev server it shows. */
  target: string | null;
  /** No dev server was found: ask the user for its address. */
  needsUrl?: boolean;
  error?: string;
}

/** Start (or reuse) the live preview. `url` is a dev server address the user typed. */
export async function startLivePreview(url?: string): Promise<LivePreviewStatus> {
  await waitForReady();
  return invoke<LivePreviewStatus>("live_preview_start", { url: url ?? null });
}

/** Stop the live preview and close its session. */
export async function stopLivePreview(): Promise<LivePreviewStatus> {
  await waitForReady();
  return invoke<LivePreviewStatus>("live_preview_stop");
}

export async function getLivePreviewStatus(): Promise<LivePreviewStatus> {
  await waitForReady();
  return invoke<LivePreviewStatus>("live_preview_status");
}

export function subscribe(onEvent: (e: SidecarEvent) => void): () => void {
  ensureTauriListener();
  localSubscribers.add(onEvent);
  return () => localSubscribers.delete(onEvent);
}

/**
 * Backstop for `waitForReady`. The Rust shell already ends a failed start with
 * its real reason (via `sidecar_port` / `sidecar-error`) and waits up to 180s
 * for a daemon that is slow to come up — first launch after an install or
 * update can sit in macOS's Gatekeeper/XProtect scan for well over 30s.
 */
const READY_BACKSTOP_MS = 200_000;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Wait until this window's agent session exists. Rejects with the concrete
 * reason as soon as the shell reports the start failed (spawn failure, crash
 * loop, session creation error) instead of a generic timeout.
 */
export async function waitForReady(): Promise<void> {
  const immediate = await invoke<number | null>("sidecar_port").catch((error: unknown) => {
    throw new Error(errorText(error));
  });
  if (typeof immediate === "number") return;
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const unlisteners: Array<() => void> = [];
    const settle = (error?: string): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      clearInterval(poll);
      for (const unlisten of unlisteners) unlisten();
      if (error === undefined) resolve();
      else reject(new Error(error));
    };
    const timeout = setTimeout(
      () => settle("The agent is taking too long to start."),
      READY_BACKSTOP_MS,
    );
    const track = (pending: Promise<() => void>): void => {
      pending
        .then((unlisten) => {
          if (settled) unlisten();
          else unlisteners.push(unlisten);
        })
        .catch(() => {});
    };
    track(appWindow.listen<number>("sidecar-ready", () => settle()));
    track(appWindow.listen<string>("sidecar-error", (event) => settle(String(event.payload))));
    const poll = setInterval(() => {
      void invoke<number | null>("sidecar_port").then(
        (port) => {
          if (typeof port === "number") settle();
        },
        (error: unknown) => settle(errorText(error)),
      );
    }, 500);
  });
}

/**
 * Restart this window's failed agent start. If the shared daemon itself gave
 * up, the shell respawns it with a fresh retry budget. Pair with re-hydrating.
 */
export async function retryWindowSession(): Promise<void> {
  await invoke("retry_window_session");
}

// ── Fleet: other machines (Machines panel, activity) ──────────────────────
// All through one Rust proxy (`agent_fleet`) onto the sidecar's /fleet/*
// routes (packages/cli/src/app-sidecar/fleet-routes.ts).

export type MachinePlatform = "linux" | "wsl2" | "macos" | "windows";

export interface MachineNotice {
  kind: "update" | "protocol" | "offline";
  text: string;
}

/** One paired machine, as the Machines panel shows it. */
export interface Machine {
  name: string;
  address: string;
  online: boolean;
  platform?: MachinePlatform;
  version?: string;
  /** Load per CPU (0..n). */
  load?: number;
  cpus?: number;
  memoryGb?: number;
  gpus: { name: string; memoryGb: number }[];
  slots?: number;
  slotsUsed?: number;
  running: { jobs: number; services: number; agents: number };
  ourJobs: number;
  labels: string[];
  modelLogin?: boolean;
  dockerOnly?: boolean;
  /** Nested Docker for jobs (absent on older machines). */
  nestedDocker?: "rootless" | "enabled" | "off";
  notices: MachineNotice[];
  addedAt: string;
}

export interface DoctorCheck {
  id: string;
  status: "ok" | "warn" | "fail" | "skip";
  detail: string;
  fix?: string;
}

export interface DoctorReport {
  node: string;
  version: string;
  protocol: number;
  checks: DoctorCheck[];
  ok: boolean;
}

export interface AddMachineResult {
  name: string;
  online: boolean;
  doctor?: DoctorReport;
}

export type FleetJobState =
  "queued" | "preparing" | "running" | "passed" | "failed" | "error" | "cancelled";

export interface FleetActivityJob {
  id: string;
  name: string;
  kind: string;
  state: FleetJobState;
  node?: string;
  summary?: string;
  evidence?: string;
  startedAt?: string;
  finishedAt?: string;
  updatedAt: string;
}

export interface FleetActivityService {
  id: string;
  name: string;
  kind: string;
  state: "starting" | "running" | "stopped" | "error";
  node: string;
  summary?: string;
  endpoints: { name: string; url: string }[];
}

export interface FleetActivity {
  jobs: FleetActivityJob[];
  services: FleetActivityService[];
}

async function fleetCall<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  await waitForReady();
  return invoke<T>("agent_fleet", { method, path, body: body ?? null }).catch((e: unknown) =>
    Promise.reject(new Error(errorText(e))),
  );
}

/** Slots in use / total: one slot runs one job or helper agent. */
export interface MachineCapacity {
  slots: number;
  slotsUsed: number;
}

export interface MachinesOverview {
  machines: Machine[];
  /** This computer's share; `estimated` when its slots are a default guess. */
  local: MachineCapacity & { estimated?: boolean };
  /** This computer plus every online machine. */
  total: MachineCapacity;
  /** This computer's EZ Coder version. */
  version: string;
}

/** Paired machines with live state, capacity totals and this computer's version. */
export function listMachines(): Promise<MachinesOverview> {
  return fleetCall("GET", "/fleet/machines");
}

/** Pair a machine from its pairing text or short code; runs its checks when reachable. */
export function addMachine(pairing: string, offline = false): Promise<AddMachineResult> {
  return fleetCall("POST", "/fleet/machines/add", { pairing, offline });
}

export function removeMachine(name: string): Promise<{ removed: boolean }> {
  return fleetCall("POST", "/fleet/machines/remove", { name });
}

/** Give the machine a new key; the old one stops working at once. */
export function rotateMachineToken(name: string): Promise<{ rotated: boolean }> {
  return fleetCall("POST", "/fleet/machines/rotate-token", { name });
}

/** Copy this computer's model logins to the machine. "exists": it has its own; ask first. */
export function shareMachineLogin(
  name: string,
  force = false,
): Promise<{ status: "shared" | "exists"; providers: string[] }> {
  return fleetCall("POST", "/fleet/machines/share-auth", { name, force });
}

export function checkMachine(name: string): Promise<DoctorReport> {
  return fleetCall("POST", "/fleet/machines/doctor", { name });
}

/** This project's fleet jobs and services. */
export function getFleetActivity(): Promise<FleetActivity> {
  return fleetCall("GET", "/fleet/activity");
}

/** The last `tail` lines of a fleet job's or service's log. */
export async function getFleetLog(
  kind: "job" | "service",
  id: string,
  tail = 200,
): Promise<string> {
  const res = await fleetCall<{ text: string }>("POST", "/fleet/log", { kind, id, tail });
  return res.text;
}
