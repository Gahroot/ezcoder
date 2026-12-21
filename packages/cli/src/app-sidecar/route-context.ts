import type { OAuthAttempt } from "./auth-routes.js";
import type { UserAwayReason } from "@prestyj/engine/internal/system-prompt.js";
import type { RunProgress, StoppedDraft } from "@prestyj/protocol";
import type { JiwaStore } from "../chat-agents/jiwa.js";
import type { MemoryStore } from "../chat-agents/memory.js";
import type { AgentSession, McpServerChange } from "@prestyj/engine/internal/core/agent-session.js";
import type { AskUserBridge } from "@prestyj/engine/internal/core/ask-user.js";
import type {
  AuthMethod,
  AuthMethodMeta,
  AuthProviderMeta,
  AppPaths,
  AuthStorage,
  LocalEndpointKind,
  LocalEndpointProbe,
} from "@prestyj/core";
import type { WorkflowCommandSpec } from "@prestyj/engine/internal/core/autopilot-gate.js";
import type {
  EffectiveNolanModel,
  NolanModelPref,
} from "@prestyj/engine/internal/core/nolan-model.js";
import type { ElicitationBridge } from "@prestyj/engine/internal/core/mcp/elicitation-bridge.js";
import type { BackgroundProcess } from "@prestyj/engine/internal/core/process-manager.js";
import type { RunClaim } from "@prestyj/engine/internal/core/run-claim.js";
import type { GoalRecord } from "@prestyj/engine/internal/core/goals-store.js";
import type { RunLifecycle } from "@prestyj/engine/internal/core/run-lifecycle.js";
import type { HfSearchRow } from "../hf-pull.js";
import type { McpReadyProbe } from "./mcp-sync.js";
import type { ServeController } from "../modes/serve-mode.js";
import type { GitHubCI } from "@prestyj/engine/internal/utils/github-ci.js";
import type { ProjectHealth } from "@prestyj/engine/internal/core/project-health-score.js";
import type { ProgressManager } from "./progress-manager.js";
import type { TrophyManager } from "./trophy-manager.js";
import type { ShellRunner } from "./shell-runs.js";
import type { PrCardQueue } from "./pr-card.js";
import type { HfPullState } from "@prestyj/protocol";
import type { PhoneControl } from "./phone-bridge/routes.js";
import type { HfPullJob, SseClient, WorkspaceMode } from "./session-types.js";
import type { Provider } from "@prestyj/ai";

/** Closure state of one `createSession` context that the per-session route
 *  handlers read and write. Built in `createSession`; `let` bindings are
 *  exposed as getter/setter pairs so writes land on the closure variable. */
export interface SessionRouteContext {
  session: AgentSession;
  selectionQueue: Promise<void>;
  readonly mode: WorkspaceMode;
  chatAgent: "general" | "therapist" | "research";
  running: boolean;
  readonly runLifecycle: RunLifecycle;
  autopilot: boolean;
  /** TLDR mode as this session uses it (always false outside Code). */
  readonly tldr: boolean;
  /** Save TLDR mode app-wide and apply it to every window. */
  readonly setTldr: (on: boolean) => Promise<void>;
  readonly nolanStatePayload: () => EffectiveNolanModel;
  readonly footerExtras: () => {
    contextWindow: number;
    gitBranch: string | null;
    isGitRepo: boolean;
    gitDirtyFileCount: number;
    gitHubIssues: number | null;
    gitHubPRs: number | null;
    gitHubRepoUrl: string | null;
    gitHubCI: GitHubCI | null;
    projectHealth: ProjectHealth | null;
    tasks: BackgroundProcess[];
    additionalRoots: string[];
    worktreeOf: string | null;
    ggWorktreeOf: string | null;
    /** A Play session (a channel's captain, or a coder): Code's lists skip it. */
    play: boolean;
  };
  readonly progress: ProgressManager;
  /** Commands the user runs themselves (`!cmd`). */
  readonly shell: ShellRunner;
  /** PR cards owed to the transcript, shown when the run ends. */
  readonly prCards: PrCardQueue;
  readonly trophies: TrophyManager;
  readonly memoryStore: MemoryStore;
  readonly jiwaStore: JiwaStore;
  clientSeq: number;
  readonly clients: Set<SseClient>;
  autopilotActive: boolean;
  readonly pendingPlanForHuman: (
    offeredGeneration: number,
  ) => { planPath: string; content: string } | null;
  readonly paths: AppPaths;
  readonly host: string;
  readonly cwd: string;
  readonly asks: AskUserBridge;
  readonly runClaim: RunClaim;
  /** This window session's daemon id. */
  readonly sessionId: string;
  /** Ids of every live window session whose cwd is `cwd`, this one included. */
  readonly sessionIdsAt: (cwd: string) => string[];
  /** Apply a saved MCP server change to every open window; result per session id. */
  readonly syncMcpServer: (
    name: string,
    probe?: McpReadyProbe,
  ) => Promise<Map<string, McpServerChange | null>>;
  /** Whether any live window session in `cwd` is working right now (see goal list status). */
  readonly busyAt: (cwd: string) => boolean;
  /** Set when this session's cwd is a Goal folder; null for every other session. */
  goal: { dir: string; record: GoalRecord } | null;
  readonly broadcast: (type: string, data: unknown) => void;
  scheduledRunActive: boolean;
  /** Why nobody watches this session's runs whatever started them (Play, Goal), or null. */
  readonly awayReason: () => UserAwayReason | null;
  readonly loadWorkflowCommandSpecs: () => Promise<WorkflowCommandSpec[]>;
  autopilotCancelled: boolean;
  readonly clearPendingPlan: () => void;
  readonly runAgent: (
    label: string,
    run: () => Promise<void>,
    reviewPending?: () => boolean,
  ) => Promise<void>;
  readonly reenterPlanModeForRevision: () => Promise<void>;
  pendingPlanPath: string | null;
  readonly runAutopilotCycle: (originalRequest: string) => Promise<void>;
  readonly runStrandedQueue: () => Promise<void>;
  readonly offerPendingPlan: () => void;
  nolanRunning: boolean;
  readonly ensureNolanSession: () => Promise<AgentSession>;
  gitBranch: string | null;
  injectedAutopilotPrompts: string[];
  readonly broadcastError: (
    type: "error" | "nolan_error" | "autopilot_error",
    logLabel: string,
    err: unknown,
  ) => void;
  pendingNolanModel: { provider: Provider; model: string } | null;
  readonly syncNolanModel: (provider: Provider, model: string) => Promise<void>;
  nolanAbort: AbortController;
  nolanSession: AgentSession | null;
  readonly runTasks: (startId: string | null, all: boolean) => Promise<void>;
  readonly auth: AuthStorage;
  localProbes: LocalEndpointProbe[];
  readonly localModelBlocker: (modelId: string) => Promise<string | undefined>;
  readonly learnServedContext: (modelId: string, load: boolean) => Promise<void>;
  /** Starts a goal in its briefing when the user's message says to. */
  readonly startGoalFromMessage: (text: string) => Promise<void>;
  nolanModelOverride: NolanModelPref | null;
  readonly syncNolanAutoModel: (provider: Provider, model: string) => Promise<void>;
  autopilotReviewing: boolean;
  taskRunAll: boolean;
  nolanAutoAbort: AbortController;
  nolanAutoSession: AgentSession | null;
  pendingCancelDrain: { generation: number; text: string; draft?: StoppedDraft } | null;
  readonly CANCEL_TIMEOUT_MS: number;
  /** The global Stop also ends a Fix all run (between steps too). */
  readonly stopFixAll: () => void;
  /** Why a typed prompt or `!` command can't run now (a Fix all run works this checkout), or null. */
  readonly fixAllHolds: () => Promise<string | null>;
  readonly deactivateApprovedPlan: () => void;
  readonly activateApprovedPlan: (planPath: string | undefined) => Promise<number>;
  readonly planProgressPayload: () => { total: number; completed: number[]; steps: string[] };
  /** The run in progress (start, tokens, step), or null between runs. */
  readonly runProgress: () => RunProgress | null;
  /** What a window joining mid-run can't rebuild from history: unsaved replies, armed hooks, compaction. */
  readonly liveRun: () => {
    streamingReply: string;
    nolanStreamingReply: string;
    armedHooks: string[];
    compacting: boolean;
  };
  readonly authStatusPayload: () => Promise<{
    providers: (Omit<AuthProviderMeta, "methodDetails"> & {
      connected: boolean;
      connectedMethods: AuthMethod[];
      activeMethod?: AuthMethod | undefined;
      oauthExhaustedUntil?: number | undefined;
      priorityNote?: string | undefined;
      methodGuidance: AuthMethodMeta[];
      claudeCodeInstalled?: boolean | undefined;
      reauthMessage?: string | undefined;
    })[];
    localConnected: boolean;
  }>;
  readonly broadcastAll: (type: string, data: unknown) => void;
  oauthAttempt: OAuthAttempt | null;
  readonly oauthInFlightProviders: Set<string>;
  readonly elicitations: ElicitationBridge;
  readonly localStatePayload: () => {
    activeModel?: string;
    endpoints: {
      id: string;
      label: string;
      baseUrl: string;
      kind: LocalEndpointKind;
      custom: boolean;
      reachable: boolean;
      reason?: string | undefined;
      models: {
        id: string;
        rawId: string;
        contextWindow: number;
        contextWindowKnown: boolean;
        supportsTools: boolean;
        supportsImages: boolean;
        supportsThinking: boolean;
        loaded?: boolean | undefined;
      }[];
    }[];
  };
  readonly scanLocalModels: (force: boolean) => Promise<LocalEndpointProbe[]>;
  hfPull: HfPullJob | null;
  readonly hfPullPayload: (s: HfPullJob) => HfPullState;
  readonly hfSearch: (query: string) => Promise<HfSearchRow[]>;
  readonly startHfPull: (repo: string) => Promise<HfPullState>;
  readonly cancelHfPull: () => boolean;
  serveController: ServeController | null;
  /** The phone bridge, once started (Settings › Remote › Phone). */
  readonly phone: () => PhoneControl | null;
}
