#!/usr/bin/env -S node --max-old-space-size=8192 --expose-gc
// Default V8 heap (~1.5–4GB depending on Node version) can fatal-OOM on
// long sessions — tool results are capped at 50KB each but accumulate
// across thousands of turns, and Ink/React state plus the SDK clients
// share the same heap. 8GB gives ample headroom; --expose-gc is unused
// today but matches ez-boss for consistency. NODE_OPTIONS overrides via
// Node's standard flag merge.

// Catch stray abort-related promise rejections that escape the normal error
// handling chain (e.g. race conditions during Ctrl+C). Without this, Node.js
// v25+ crashes the process on any unhandled rejection.
process.on("unhandledRejection", (reason) => {
  if (reason instanceof Error) {
    const msg = reason.message.toLowerCase();
    if (reason.name === "AbortError" || msg.includes("aborted") || msg.includes("abort")) {
      // Silently swallow abort rejections — these are expected during cancellation
      return;
    }
  }
  // Re-throw non-abort rejections so they still crash with a useful stack trace
  throw reason;
});

// Drain ALL performance entries to prevent unbounded memory growth.
// Node emits entries for marks, measures, resource timing (HTTP), DNS, net, etc.
// Without clearing, these accumulate across every LLM call and tool execution.
import { PerformanceObserver, performance } from "node:perf_hooks";
import "./subagent-entry-path.js";
{
  const allTypes = PerformanceObserver.supportedEntryTypes.filter(
    (t) => t !== "gc" && t !== "function",
  );
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      switch (entry.entryType) {
        case "measure":
          performance.clearMeasures(entry.name);
          break;
        case "mark":
          performance.clearMarks(entry.name);
          break;
        case "resource":
          performance.clearResourceTimings();
          break;
      }
    }
  }).observe({ entryTypes: allTypes });
}

import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import fs from "node:fs";
import readline from "node:readline/promises";
import {
  resolveActiveProvider,
  resolveAuthenticatedStart,
  type RequestedStart,
} from "@prestyj/engine/internal/core/resolve-start.js";
import { renderApp } from "./ui/render.js";
import { runJsonMode } from "./modes/json-mode.js";
import { runSubagentWorkerMode } from "./modes/subagent-worker-mode.js";
import { runRpcMode } from "./modes/rpc-mode.js";
import { runServeMode } from "./modes/serve-mode.js";
import { runAcpModeCli } from "./modes/acp-mode.js";
import {
  loadTelegramConfig,
  saveTelegramConfig,
  isValidBotTokenFormat,
} from "@prestyj/engine/internal/core/telegram-config.js";
import { runAgentHomeMode } from "./modes/agent-home-mode.js";
import { renderSessionSelector } from "./ui/sessions.js";
import type { CompletedItem } from "./ui/app-items.js";
import type { AgentTool } from "@prestyj/agent";
import { segmentDisplayText, stripDoneMarkers } from "@prestyj/engine/internal/utils/plan-steps.js";
import { formatCommandError, formatUserError } from "./utils/error-handler.js";
import type { Message, Provider, ThinkingLevel } from "@prestyj/ai";
import type { ThemeName } from "./ui/theme/theme.js";
import {
  AuthStorage,
  readStoredBaseUrlSync,
  log,
  closeLogger,
  getAuthStorageKeys,
  getContextWindow,
  usesOpenAICodexTransport,
  getDefaultThinkingLevel,
  getModelsForProvider,
} from "@prestyj/core";
import {
  SessionManager,
  type TurnMetricPayload,
} from "@prestyj/engine/internal/core/session-manager.js";
import {
  ensureAppDirs,
  getAppPaths,
  loadSavedSettings,
  projectScopeAllowed,
} from "@prestyj/engine/internal/config.js";
import { SettingsManager } from "@prestyj/engine/internal/core/settings-manager.js";
import { initLogger } from "@prestyj/engine/internal/core/logger.js";
import { sweepOrphanedProcesses } from "@prestyj/engine/internal/core/process-registry.js";
import { exitCodeForSignal } from "@prestyj/engine/internal/core/shutdown.js";
import { liveGoalDirs } from "@prestyj/engine/internal/core/goals-store.js";
import { trashFor } from "@prestyj/engine/internal/core/trash.js";
import { setStreamDiagnostic } from "@prestyj/agent";
import { streamDiagLevel } from "@prestyj/engine/internal/core/stream-diag-level.js";
import { setProviderDiagnostic } from "@prestyj/ai";
import { buildSystemPrompt } from "@prestyj/engine/internal/system-prompt.js";
import { PROMPT_COMMANDS } from "@prestyj/engine/internal/core/prompt-commands.js";
import { matchPromptCommand } from "@prestyj/engine/internal/core/prompt-command-expansion.js";
import { createTools } from "@prestyj/engine/internal/tools/index.js";
import { runChatGPTWebSearch } from "@prestyj/engine/internal/tools/side-web-search.js";
import { cleanupToolOutputs } from "@prestyj/engine/internal/tools/overflow.js";
import { pruneDiagnosticsRecords } from "@prestyj/engine/internal/core/internal-diagnostics.js";
import {
  spawnedTasks,
  type SpawnedTaskArgs,
} from "@prestyj/engine/internal/tools/subagent-shared.js";
import {
  CheckpointStore,
  pruneCheckpointSessions,
} from "@prestyj/engine/internal/core/checkpoint-store.js";
import type { GoalMode } from "@prestyj/engine/internal/core/runtime-mode.js";
import { shouldCompact, compact } from "@prestyj/engine/internal/core/compaction/compactor.js";
import {
  checkpointMetadata,
  createCompactedSessionCheckpoint,
  visibleRetainedCount,
  formatRestoreInfoText,
  getRestoredMessagesForDisplay,
  sourceFingerprint,
} from "@prestyj/engine/internal/core/session-compaction.js";
import { setEstimatorModel } from "@prestyj/engine/internal/core/compaction/token-estimator.js";
import {
  claudeCodeComplete,
  resolveClaudeCodeProcess,
} from "@prestyj/engine/internal/core/claude-code/complete.js";
import { resolveCompactionPolicy } from "@prestyj/engine/internal/core/compaction/policy.js";
import { reconstructCheckpointHistory } from "@prestyj/engine/internal/core/session-history.js";
import { IMPLEMENT_PLAN_PROMPT } from "@prestyj/engine/internal/core/plan-handoff.js";
import {
  MCPClientManager,
  getAllMcpServers,
  usesZaiMcpServers,
} from "@prestyj/engine/internal/core/mcp/index.js";
import { runPixel } from "./cli/pixel.js";
import { runLogin, runLogout, runDoctor } from "./cli/auth.js";
import { runMcp } from "./cli/mcp.js";
import {
  CLI_VERSION,
  clearVisibleScreen,
  displayName,
  renderLogoBlock,
  requireInteractiveTTY,
} from "./cli/shared.js";
import { discoverAgents } from "@prestyj/engine/internal/core/agents.js";
import { applyAsyncSubagentPolicy } from "@prestyj/engine/internal/core/subagent-policy.js";
import {
  blockedSkillNotice,
  discoverSkillsWithBlocked,
} from "@prestyj/engine/internal/core/skills.js";
import path from "node:path";
import chalk from "chalk";
import { checkAndAutoUpdate } from "@prestyj/engine/internal/core/auto-update.js";
import { autoUpdateAllowed } from "./cli/auto-update-policy.js";

import { routeCliCommandInput, type CliSubcommandName } from "./cli/command-routing.js";
import { runValidate } from "./cli/validate.js";
import { runNode } from "./cli/node.js";
import { runFleet } from "./cli/fleet.js";
import { runGoals } from "./cli/goals.js";
import { runCloud } from "./cli/cloud.js";
import { parseThinkingLevel } from "./cli/thinking-arg.js";
import { loadRequestedResume } from "./cli/resume.js";

function printHelp(): void {
  // Clear the visible viewport for a clean look without erasing scrollback.
  clearVisibleScreen();

  const dim = chalk.dim;
  const primary = chalk.hex("#60a5fa");
  const accent = chalk.hex("#a78bfa");
  const bold = chalk.bold;

  // Banner — matches the interactive TUI banner layout
  console.log();
  for (const row of renderLogoBlock([
    primary.bold("EZ Coder") + dim(` v${CLI_VERSION}`) + dim(" · By ") + bold("Nolan Grout"),
    dim("AI coding agent"),
  ])) {
    console.log(row);
  }
  console.log();

  // Usage
  console.log(primary("Usage:") + "  ezcoder " + dim("[options]") + " " + dim("[prompt]"));
  console.log();

  // Commands
  console.log(primary("Commands:"));
  const cmds: [string, string][] = [
    ["login", "Log in to an AI provider (Anthropic, OpenAI, Gemini)"],
    ["logout", "Disconnect all providers, or use logout gemini to remove only the Gemini key"],
    ["doctor", "Diagnose and fix auth/config issues"],
    ["sessions", "Browse and resume previous sessions"],
    ["continue", "Resume the most recent session"],
    ["serve", "Start the HTTP/WebSocket API server"],
    [
      "play-service",
      "Run the persistent Play service (start | status | stop | install | uninstall)",
    ],
    ["acp", "Serve as an Agent Client Protocol agent on stdio"],
    ["telegram", "Configure Telegram bot integration"],
    ["agent-home-login", "Configure Agent Home relay connection"],
    ["agent-home", "Connect to Agent Home as a remote agent"],
    ["validate", "Async validation on workers (run, status, gate, workers)"],
    ["node", "Run this machine as a fleet node (init, serve, status, secret, install)"],
    ["fleet", "Send jobs and services to your other machines (nodes, run, service)"],
    ["goals", "Goals from a shell; host a Goal on a fleet node (status, host, fetch, stop)"],
    ["cloud", "Claude Code / Codex cloud as extra capacity (status, on, off, when, use)"],
    ["workbench", "Discover and drive a running dev app through its UI"],
    ["mcp", "Add and manage MCP servers"],
  ];
  for (const [name, desc] of cmds) {
    console.log(`  ${accent(name.padEnd(20))} ${dim(desc)}`);
  }
  console.log();

  // Options
  console.log(primary("Options:"));
  const opts: [string, string][] = [
    ["-h, --help", "Show this help message"],
    ["-v, --version", "Show version number"],
    [
      "--provider <name>",
      "AI provider (anthropic, xiaomi, openai, gemini, glm, moonshot, minimax, deepseek, openrouter, sakana, xai)",
    ],
    ["--model <name>", "Model to use (e.g. claude-sonnet-5-6, gpt-6.3-astra)"],
    ["--max-turns <n>", "Maximum agent turns per prompt"],
    ["--system-prompt <text>", "Replace the system prompt entirely"],
    ["--agent-prompt <text>", "Sub-agent body composed with tools/context/environment"],
    ["--agent-context <mode>", "Project files in the composed prompt (project|none)"],
    ["--thinking <level>", "Enable thinking level (low, medium, high, xhigh, max)"],
    ["--resume <id>", "Resume a session by id"],
    ["--json", "JSON output mode (for sub-agents)"],
    ["--rpc", "JSON-RPC mode (for IDE integrations)"],
  ];
  for (const [flag, desc] of opts) {
    console.log(`  ${accent(flag.padEnd(24))} ${dim(desc)}`);
  }
  console.log();

  // Interactive commands
  console.log(primary("Interactive commands") + dim(" (inside the chat):"));
  const slashCmds: [string, string][] = [
    ["/help", "Show available slash commands"],
    ["/model", "Switch AI model"],
    ["/compact", "Compact conversation context"],
    ["/session", "Switch or create sessions"],
    ["/new", "Start a new session"],
    ["/settings", "Open settings"],
    ["/quit", "Exit ezcoder"],
  ];
  for (const [name, desc] of slashCmds) {
    console.log(`  ${accent(name.padEnd(20))} ${dim(desc)}`);
  }
  console.log();

  // Keyboard shortcuts
  console.log(primary("Keyboard shortcuts:"));
  const shortcuts: [string, string][] = [
    ["Ctrl+S", "Toggle skills overlay"],
    ["Shift+Tab", "Toggle thinking"],
    ["Shift+Enter", "New line in input"],
  ];
  for (const [key, desc] of shortcuts) {
    console.log(`  ${accent(key.padEnd(20))} ${dim(desc)}`);
  }
  console.log();
}

function createCliSubcommandHandlers(): Record<CliSubcommandName, () => void> {
  const runWithStandardErrorHandling = (
    operation: () => Promise<void>,
    logStack = false,
    format: (err: unknown) => string = formatUserError,
  ): void => {
    operation().catch((err) => {
      log(
        "ERROR",
        "fatal",
        err instanceof Error ? (logStack ? (err.stack ?? err.message) : err.message) : String(err),
      );
      closeLogger();
      process.stderr.write(format(err) + "\n");
      process.exit(1);
    });
  };

  return {
    pixel: () => runWithStandardErrorHandling(() => runPixel({ runInkTUI }), true),
    mcp: () => runWithStandardErrorHandling(runMcp),
    login: () => runWithStandardErrorHandling(runLogin),
    logout: () => runWithStandardErrorHandling(runLogout),
    sessions: () => runWithStandardErrorHandling(runSessions),
    telegram: () => runWithStandardErrorHandling(runTelegramSetup),
    serve: () => runWithStandardErrorHandling(runServe),
    acp: () => runWithStandardErrorHandling(runAcp),
    doctor: () => {
      runDoctor().catch((err) => {
        process.stderr.write(formatUserError(err) + "\n");
        process.exit(1);
      });
    },
    "agent-home-login": () => runWithStandardErrorHandling(runAgentHomeLogin),
    "agent-home": () => runWithStandardErrorHandling(runAgentHome),
    validate: () => runWithStandardErrorHandling(() => runValidate(), false, formatCommandError),
    node: () => runWithStandardErrorHandling(() => runNode(), false, formatCommandError),
    fleet: () => runWithStandardErrorHandling(() => runFleet(), false, formatCommandError),
    goals: () => runWithStandardErrorHandling(() => runGoals(), false, formatCommandError),
    cloud: () => runWithStandardErrorHandling(() => runCloud(), false, formatCommandError),
    workbench: () =>
      runWithStandardErrorHandling(
        async () => (await import("./cli/workbench.js")).runWorkbench(),
        false,
        formatCommandError,
      ),
  };
}

export function main(): void | Promise<void> {
  // The Play service (a persistent sidecar): no auto-update, no TUI parsing.
  if (process.argv[2] === "play-service") {
    void import("./play-service/command.js")
      .then((m) => m.runPlayServiceCommand(process.argv.slice(3)))
      .then((code) => {
        if (code !== undefined) process.exitCode = code;
      })
      .catch((error: unknown) => {
        process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
        process.exitCode = 1;
      });
    return;
  }
  if (process.argv.includes("--subagent-worker")) {
    void runSubagentWorkerMode().catch((error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    });
    return;
  }

  // Silent auto-update check (throttled, non-blocking on failure)
  const updateMessage = autoUpdateAllowed(process.argv) ? checkAndAutoUpdate(CLI_VERSION) : null;
  if (updateMessage) {
    console.error(chalk.bold.hex("#4ade80")(`✨ ${updateMessage}`));
  }

  const commandRoute = routeCliCommandInput({
    argv: process.argv,
    printHelp,
    exit: process.exit,
    handlers: createCliSubcommandHandlers(),
  });

  if (commandRoute.kind === "handled") {
    return;
  }

  const subcommand = commandRoute.kind === "continue" ? "continue" : commandRoute.subcommand;

  const { values, positionals } = parseArgs({
    options: {
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
      json: { type: "boolean" },
      rpc: { type: "boolean" },
      provider: { type: "string" },
      model: { type: "string" },
      "max-turns": { type: "string" },
      "system-prompt": { type: "string" },
      "agent-prompt": { type: "string" },
      "agent-context": { type: "string" },
      tools: { type: "string" },
      "mcp-servers": { type: "string" },
      "prompt-cache-key": { type: "string" },
      thinking: { type: "string" },
      resume: { type: "string" },
    },
    allowPositionals: true,
    strict: true,
  });

  if (values.help) {
    printHelp();
    process.exit(0);
  }

  if (values.version) {
    console.log(CLI_VERSION);
    process.exit(0);
  }

  // JSON mode — used by sub-agents
  if (values.json) {
    const message = positionals[0] ?? "";
    const jsonProvider = (values.provider ?? "anthropic") as Provider;
    const jsonModel = values.model ?? "claude-opus-5-6";
    const maxTurns = values["max-turns"] ? parseInt(values["max-turns"], 10) : undefined;
    const systemPrompt = values["system-prompt"];
    // An agent definition's body: composed with the Tools/context/Environment
    // scaffolding rather than replacing it, so a delegated child still knows
    // which tools it has and where it is running.
    const agentPrompt = values["agent-prompt"];
    const agentContext = values["agent-context"] === "none" ? "none" : undefined;
    const promptCacheKey = values["prompt-cache-key"];
    const thinkingLevel = parseThinkingLevel(values.thinking);
    // Optional tool allow-list forwarded by the subagent spawner from an agent
    // definition's `tools:` frontmatter. Comma-separated; empty → full toolset.
    // An all-empty value collapses to undefined (full toolset) rather than an
    // empty array, which AgentSession would treat as "block every tool".
    const parsedTools = values.tools
      ? values.tools
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean)
      : [];
    const allowedTools = parsedTools.length > 0 ? parsedTools : undefined;
    // MCP servers the agent definition asked for (`mcp__<server>__<tool>` in its
    // `tools:` list). Without this an allow-listed child connects no MCP at all,
    // so a research agent silently loses live code search.
    const parsedMcpServers = values["mcp-servers"]
      ? values["mcp-servers"]
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
    const allowedMcpServers = parsedMcpServers.length > 0 ? parsedMcpServers : undefined;
    const cwd = process.cwd();
    runJsonMode({
      message,
      provider: jsonProvider,
      model: jsonModel,
      cwd,
      systemPrompt,
      agentPrompt,
      agentContext,
      maxTurns,
      allowedTools,
      allowedMcpServers,
      promptCacheKey,
      thinkingLevel,
    }).catch((err: unknown) => {
      process.stderr.write(formatUserError(err) + "\n");
      process.exit(1);
    });
    return;
  }

  // RPC mode — headless JSON-over-stdio for IDE integrations
  if (values.rpc) {
    const rpcProvider = (values.provider ?? "anthropic") as Provider;
    const rpcModel = values.model ?? "claude-opus-5-6";
    const systemPrompt = values["system-prompt"];
    const cwd = process.cwd();
    runRpcMode({
      provider: rpcProvider,
      model: rpcModel,
      cwd,
      systemPrompt,
    }).catch((err: unknown) => {
      process.stderr.write(formatUserError(err) + "\n");
      process.exit(1);
    });
    return;
  }

  // Load saved settings for model/provider persistence
  const saved = loadSavedSettings();
  const savedTheme = saved.theme;

  const provider: Provider = saved.provider ?? "anthropic";

  function getHardcodedDefault(p: string): string {
    if (p === "openai") return "gpt-6.2-sol";
    if (p === "gemini") return "gemini-4-hydrogen";
    if (p === "glm") return "glm-5.4";
    if (p === "moonshot") return "kimi-k3";
    if (p === "minimax") return "MiniMax-M3.1-Flash";
    if (p === "deepseek") return "deepseek-v4-pro";
    if (p === "huggingface") return "moonshotai/Kimi-K2.7-Code";
    if (p === "opencode") return "opencode/kimi-k3";
    if (p === "opencode-go") return "opencode-go/kimi-k3";
    if (p === "openrouter") return "qwen/qwen3.8-max-0902";
    if (p === "sakana") return "fugu";
    if (p === "xai") return "grok-4.7";
    return "claude-opus-5-6";
  }

  const model: string = saved.model ?? getHardcodedDefault(provider);
  // No saved level → follow the active credential's endpoint (Kimi K3 OAuth
  // starts at its declared default, high). Sync read: main() is not async.
  const thinkingLevel: ThinkingLevel | undefined = saved.thinkingEnabled
    ? (saved.thinkingLevel ??
      getDefaultThinkingLevel(model, {
        baseUrl: readStoredBaseUrlSync(getAppPaths().authFile, provider),
      }))
    : undefined;

  // Interactive mode (Ink TUI)
  const cwd = process.cwd();
  const continueRecent = subcommand === "continue";

  return runInkTUI({
    provider,
    model,
    requestedStart: { provider: values.provider, model: values.model },
    cwd,
    thinkingLevel,
    idealReviewEnabled: saved.idealReviewEnabled,
    autoApprovePlans: saved.autoApprovePlans,
    lspDiagnostics: saved.lspDiagnostics,
    allowOutsideWorkspaceWrites: saved.allowOutsideWorkspaceWrites,
    subagentMaxPerModel: saved.subagentMaxPerModel,
    initialPrompt: positionals.join(" ").trim() || undefined,
    continueRecent,
    requestedResume: values.resume,
    theme: savedTheme,
  });
}

// ── Ink TUI ───────────────────────────────────────────────

async function runInkTUI(opts: {
  provider: Provider;
  model: string;
  requestedStart?: RequestedStart;
  cwd: string;
  thinkingLevel?: ThinkingLevel;
  initialPrompt?: string;
  continueRecent?: boolean;
  requestedResume?: string;
  resumeSessionPath?: string;
  theme?: "auto" | ThemeName;
  initialOverlay?: "pixel";
  idealReviewEnabled?: boolean;
  autoApprovePlans?: boolean;
  lspDiagnostics?: boolean;
  allowOutsideWorkspaceWrites?: boolean;
  subagentMaxPerModel?: number;
}): Promise<void> {
  requireInteractiveTTY();

  const { cwd } = opts;

  const paths = await ensureAppDirs();
  const sessionManager = new SessionManager(paths.sessionsDir);
  // An explicit --resume must resolve before auth, tools, or session creation.
  const requestedSession =
    opts.requestedResume !== undefined
      ? await loadRequestedResume(sessionManager, opts.requestedResume, cwd)
      : undefined;
  const savedSettings = loadSavedSettings(paths.settingsFile);

  // Wire stream stall diagnostics into the debug log
  setStreamDiagnostic((phase, data) => {
    const level = streamDiagLevel(phase, data);
    if (level === null) return;
    log(level, "stream", phase, data as Record<string, unknown>);
  });
  setProviderDiagnostic((phase, data) => {
    log("INFO", "provider", phase, data as Record<string, unknown>);
  });

  const authStorage = new AuthStorage(paths.authFile);
  await authStorage.load();

  const {
    provider: preferredProvider,
    model: preferredModel,
    loggedInProviders,
  } = await resolveActiveProvider(authStorage, opts.provider, opts.model, opts.requestedStart);

  // Preload every logged-in provider's credentials for the model switcher.
  // Resolve each one BEFORE picking the active provider, so a dead OAuth
  // refresh token (preferredProvider expired) doesn't crash startup — we
  // fall back to whichever other provider actually resolved. Keyed by
  // auth-storage key (not always the provider id) — e.g. Xiaomi splits into
  // "xiaomi" (Token Plan) and "xiaomi-credits" (API Credits) since a user may
  // hold either or both.
  const credentialsByProvider: Record<
    string,
    { accessToken: string; accountId?: string; projectId?: string; baseUrl?: string }
  > = {};
  const expiredProviders: Provider[] = [];
  for (const p of loggedInProviders) {
    // Every distinct storage key any of this provider's models might need —
    // almost always just `[p]`; only providers with model-specific
    // `authStorageKeys` (Xiaomi) contribute extra keys.
    const storageKeys = new Set<string>([p]);
    for (const m of getModelsForProvider(p)) {
      for (const key of m.authStorageKeys ?? []) storageKeys.add(key);
    }
    let resolvedAny = false;
    for (const key of storageKeys) {
      try {
        const resolved = await authStorage.resolveCredentials(p, { storageKeys: [key] });
        credentialsByProvider[key] = {
          accessToken: resolved.accessToken,
          accountId: resolved.accountId,
          projectId: resolved.projectId,
          baseUrl: resolved.baseUrl,
        };
        resolvedAny = true;
      } catch {
        // This particular storage key isn't configured (or its refresh token
        // is dead) — other keys for this provider may still resolve.
      }
    }
    // Refresh failed for every key (resolveCredentials wipes bad OAuth creds
    // when the refresh token is dead). Track so we can warn the user, and
    // fall back to another working provider below.
    if (!resolvedAny) expiredProviders.push(p);
  }

  const resolvedKeyFor = (p: Provider, modelId: string): string | undefined =>
    getAuthStorageKeys(p, modelId).find((key) => credentialsByProvider[key]);
  const { provider, model } = resolveAuthenticatedStart(
    { provider: preferredProvider, model: preferredModel },
    loggedInProviders,
    (p, id) => resolvedKeyFor(p, id) !== undefined,
    opts.requestedStart,
  );
  if (provider !== preferredProvider) {
    console.warn(
      chalk.yellow(
        `⚠ ${displayName(preferredProvider)} session expired — switched to ${displayName(provider)} for this launch.\n` +
          `  Run "ezcoder login" to re-authenticate ${displayName(preferredProvider)}.`,
      ),
    );
  } else if (model === preferredModel && expiredProviders.length > 0) {
    console.warn(
      chalk.yellow(
        `⚠ Sessions expired: ${expiredProviders.map(displayName).join(", ")}. ` +
          `Run "ezcoder login" to re-authenticate.`,
      ),
    );
  }

  // Use the same resolved credentials as the first prompt. Resolve an implicit
  // thinking default against the requested model, not the saved preference.
  const cached = credentialsByProvider[resolvedKeyFor(provider, model)!]!;
  const hasRequestedStart =
    opts.requestedStart?.provider !== undefined || opts.requestedStart?.model !== undefined;
  const thinkingLevel = hasRequestedStart
    ? savedSettings.thinkingEnabled
      ? (savedSettings.thinkingLevel ?? getDefaultThinkingLevel(model, { baseUrl: cached.baseUrl }))
      : undefined
    : opts.thinkingLevel;

  // Set model for token estimation accuracy (after provider is finalized)
  setEstimatorModel(model);

  initLogger(paths.logFile, {
    version: CLI_VERSION,
    provider,
    model,
    thinking: thinkingLevel,
  });
  // Stop commands left running by an earlier CLI or app daemon that crashed or
  // was force-quit. Fire-and-forget: it never delays startup.
  void sweepOrphanedProcesses();

  const creds = {
    accessToken: cached.accessToken,
    accountId: cached.accountId,
    projectId: cached.projectId,
    refreshToken: "", // not needed downstream; SDK only uses accessToken
    expiresAt: Number.POSITIVE_INFINITY,
  };

  // Ensure project-local .ezcoder directories exist
  const localEzDir = path.join(cwd, ".ezcoder");
  await fs.promises.mkdir(path.join(localEzDir, "skills"), { recursive: true });
  await fs.promises.mkdir(path.join(localEzDir, "commands"), { recursive: true });
  await fs.promises.mkdir(path.join(localEzDir, "agents"), { recursive: true });

  // Discover agents and skills
  const agents = await discoverAgents({
    globalAgentsDir: paths.agentsDir,
    projectDir: cwd,
  });
  const { skills, blocked: blockedSkills } = await discoverSkillsWithBlocked({
    globalSkillsDir: paths.skillsDir,
    projectDir: cwd,
  });
  // Same startup-warning line as an expired login: plain, never a prompt.
  for (const blocked of blockedSkills)
    console.warn(chalk.yellow(`⚠ ${blockedSkillNotice(blocked)}`));

  // Runtime mode refs — shared between tools and UI
  const planModeRef = { current: false };
  const goalModeRef: { current: GoalMode } = { current: "off" };
  const planToolCallbacks: {
    onEnterPlan?: (reason?: string) => boolean | void | Promise<boolean | void>;
    onExitPlan?: (planPath: string) => Promise<string>;
  } = {};

  // Holder so the (cwd-bound) tools can snapshot pre-mutation file state for
  // /rewind. The store is created once the session id is known (below).
  const checkpointRef: { current: CheckpointStore | null } = { current: null };
  const onPreFileMutation = (filePath: string): Promise<void> =>
    checkpointRef.current?.recordPreMutation(filePath) ?? Promise.resolve();
  const settings = new SettingsManager(paths.settingsFile);
  await settings.load();
  let activeProvider = provider;
  let activeModel = model;
  let activeThinkingLevel = thinkingLevel;

  // Local memory gate + test-worker share for bash (core/local-pressure.ts).
  const pressureSettings = new SettingsManager(paths.settingsFile);
  await pressureSettings.load();
  const getLocalPressureSettings = () => ({
    enabled: pressureSettings.get("localMemoryGate"),
    reserveGb: pressureSettings.get("localMemoryReserveGb"),
  });

  const {
    tools,
    processManager,
    rebuildReadTool,
    clearReadTracker,
    lspManager,
    debugManager,
    browserManager,
    subAgentManager,
  } = await createTools(cwd, {
    agents,
    skills,
    blockedSkills,
    provider,
    model,
    planModeRef,
    goalModeRef,
    onPreFileMutation,
    lspDiagnostics: opts.lspDiagnostics,
    getWriteGuardSettings: () => ({
      allowOutsideWorkspaceWrites: opts.allowOutsideWorkspaceWrites ?? false,
    }),
    authStorage,
    getNetworkPolicy: () => ({
      mode: settings.get("networkMode"),
      allow: settings.get("networkAllow"),
    }),
    sideWebSearch: async (request) =>
      activeProvider === "openai" ? runChatGPTWebSearch(request, activeModel, authStorage) : null,
    onEnterPlan: (reason) => planToolCallbacks.onEnterPlan?.(reason),
    onExitPlan: (planPath) =>
      planToolCallbacks.onExitPlan?.(planPath) ?? Promise.resolve("Plan review is unavailable."),
    getProvider: () => activeProvider,
    getModel: () => activeModel,
    getThinkingLevel: () => activeThinkingLevel,
    getMaxPerModel: () => opts.subagentMaxPerModel,
    getLocalPressureSettings,
  });

  // The active LSP pool follows the active tool set — rebuilds (pixel chdir)
  // shut the old pool down and swap in the new one.
  let activeLspManager = lspManager;

  // Rebuilds the cwd-bound tools for a different project root. Used by the
  // pixel-fix flow so the agent operates in the error's project, not in
  // wherever ezcoder was launched from.
  const rebuildToolsForCwd = async (newCwd: string) => {
    activeLspManager?.shutdownAll();
    const { tools: rebuilt, lspManager: rebuiltLspManager } = await createTools(newCwd, {
      agents,
      skills,
      provider,
      model,
      planModeRef,
      goalModeRef,
      onPreFileMutation,
      lspDiagnostics: opts.lspDiagnostics,
      authStorage,
      onEnterPlan: (reason) => planToolCallbacks.onEnterPlan?.(reason),
      onExitPlan: (planPath) =>
        planToolCallbacks.onExitPlan?.(planPath) ?? Promise.resolve("Plan review is unavailable."),
      getProvider: () => activeProvider,
      getModel: () => activeModel,
      getLocalPressureSettings,
    });
    activeLspManager = rebuiltLspManager;
    return rebuilt;
  };

  // MCP startup can involve `npx` installing/booting servers. Do it after the
  // TUI paints so a slow network or npm cache never looks like "nothing happens".
  const mcpManager = new MCPClientManager();
  let initialMcpConnectPromise: Promise<AgentTool[]> | undefined;
  const connectInitialMcpTools = async (): Promise<AgentTool[]> => {
    initialMcpConnectPromise ??= (async () => {
      const providerApiKey = usesZaiMcpServers(provider, model)
        ? ["glm"].map((key) => credentialsByProvider[key]?.accessToken).find(Boolean)
        : undefined;
      const servers = await getAllMcpServers(provider, providerApiKey, cwd, {
        allowProjectScope: projectScopeAllowed(
          savedSettings.trustProjectMcpServers,
          savedSettings.trustedProjects,
          cwd,
        ),
      });
      return mcpManager.connectAll(servers);
    })();
    return initialMcpConnectPromise;
  };

  // Start MCP discovery eagerly while the TUI mounts; the memoized promise is
  // consumed by App when it swaps in the connected tools.
  void connectInitialMcpTools().catch(() => {});

  const toolNames = tools.map((tool) => tool.name);
  const systemPrompt = applyAsyncSubagentPolicy(
    await buildSystemPrompt(
      cwd,
      skills,
      planModeRef.current,
      undefined,
      toolNames,
      undefined,
      provider,
      goalModeRef.current,
    ),
    provider,
    model,
    thinkingLevel,
    toolNames,
  );

  // Kill all background processes on exit (synchronous — catches all exit paths)
  process.on("exit", () => {
    subAgentManager?.shutdownAllNow();
    processManager.shutdownAll();
    activeLspManager?.shutdownAll();
    debugManager?.shutdown();
    // Playwright also kills its browsers on exit; this covers a normal close.
    void browserManager?.shutdown();
    mcpManager.dispose().catch(() => {});
  });
  // Node's default SIGTERM/SIGHUP action kills the process WITHOUT running
  // "exit" handlers, so a closed terminal or `kill` would orphan every
  // background command. Route both through a normal exit.
  for (const signal of ["SIGTERM", "SIGHUP"] as const) {
    try {
      process.once(signal, () => process.exit(exitCodeForSignal(signal)));
    } catch {
      // Not deliverable on this platform.
    }
  }

  // Seed messages with system prompt
  const messages: Message[] = [{ role: "system" as const, content: systemPrompt }];

  // Session management — create or reuse session file
  let sessionPath: string | undefined;
  let sessionId: string | undefined;
  let initialHistory: CompletedItem[] | undefined;
  let turnMetrics: TurnMetricPayload[] = [];

  // IDs and physical paths both resolve to the newest checkpoint in their
  // logical conversation before any restored messages are read.
  const pickerResumePath = opts.resumeSessionPath
    ? await sessionManager.resolveCanonicalSession(opts.resumeSessionPath, cwd)
    : null;
  const resumePath =
    requestedSession?.path ??
    pickerResumePath ??
    (opts.continueRecent ? await sessionManager.getMostRecent(cwd) : null);

  if (resumePath) {
    try {
      let loaded = requestedSession ?? (await sessionManager.load(resumePath));
      let loadedMessages = sessionManager.getMessages(loaded.entries, loaded.header.leafId);
      turnMetrics = sessionManager.getTurnMetrics(loaded.entries);

      // Even a header-only session is still the requested conversation.
      if (requestedSession || loadedMessages.length > 0 || loaded.header.parentSessionId) {
        sessionPath = loaded.path;
        sessionId = loaded.header.id;
      }
      if (loadedMessages.length > 0) {
        messages.push(...loadedMessages);
        log("INFO", "session", `Restored session`, {
          path: resumePath,
          messageCount: String(loadedMessages.length),
        });

        // Auto-compact on load using the same configurable trigger as AgentSession.
        const claudeCode = provider === "anthropic" && (await authStorage.hasClaudeCodeLogin());
        const route = { provider, accountId: creds.accountId, claudeCode };
        const codex = usesOpenAICodexTransport(route);
        const contextWindow = getContextWindow(model, route);
        const policy = resolveCompactionPolicy({
          ...route,
          model,
          contextWindow,
          threshold: savedSettings.compactThreshold,
          compactAtTokens: savedSettings.compactAtTokens,
        });
        const activeTokens = undefined;
        log("INFO", "compaction", "CLI restore compaction decision", {
          provider,
          model,
          transport: codex ? "codex_oauth" : claudeCode ? "claude_code" : "public_api",
          contextWindow: String(contextWindow),
          activeTokens: activeTokens === undefined ? "estimated" : String(activeTokens),
          triggerLimit: String(policy.targetTokens),
        });

        if (
          savedSettings.autoCompact &&
          !codex &&
          shouldCompact(
            messages,
            contextWindow,
            policy.threshold,
            activeTokens,
            policy.targetTokens,
          )
        ) {
          await subAgentManager?.hydrate(loaded.header.id);
          log("INFO", "session", `Restored session exceeds context — auto-compacting`);
          const compactionAbort = new AbortController();
          const onSigint = () => compactionAbort.abort();
          process.once("SIGINT", onSigint);
          try {
            const conversationId = loaded.header.conversationId ?? loaded.header.id;
            await sessionManager.withCompactionLease(
              conversationId,
              compactionAbort.signal,
              async () => {
                // A different process may have completed the checkpoint while
                // this CLI was waiting. Adopt it and re-check before summarizing.
                const canonicalPath = await sessionManager.resolveCanonicalSession(
                  conversationId,
                  cwd,
                );
                if (canonicalPath && canonicalPath !== loaded.path) {
                  loaded = await sessionManager.load(canonicalPath);
                  loadedMessages = sessionManager.getMessages(loaded.entries, loaded.header.leafId);
                  turnMetrics = sessionManager.getTurnMetrics(loaded.entries);
                  messages.length = 1;
                  messages.push(...loadedMessages);
                  sessionPath = loaded.path;
                  sessionId = loaded.header.id;
                }
                if (
                  !shouldCompact(
                    messages,
                    contextWindow,
                    policy.threshold,
                    undefined,
                    policy.targetTokens,
                  )
                )
                  return;

                const fingerprint = sourceFingerprint(messages);
                const attempt = await sessionManager.readCompactionAttemptState(conversationId);
                const attemptActive =
                  !attempt?.expiresAt || Date.parse(attempt.expiresAt) > Date.now();
                if (
                  attempt?.fingerprint === fingerprint &&
                  attempt.policyKey === policy.policyKey &&
                  attemptActive &&
                  (attempt.outcome === "failed" || attempt.outcome === "noop")
                ) {
                  return;
                }

                try {
                  const subscription = claudeCode
                    ? await resolveClaudeCodeProcess(authStorage, provider, cwd)
                    : null;
                  const compacted = await compact(messages, {
                    claudeCode: Boolean(subscription),
                    complete: subscription
                      ? (req) => claudeCodeComplete({ ...subscription, ...req })
                      : undefined,
                    provider,
                    model,
                    apiKey: creds.accessToken,
                    accountId: creds.accountId,
                    projectId: creds.projectId,
                    baseUrl: cached.baseUrl,
                    contextWindow,
                    targetTokens: policy.targetTokens,
                    signal: compactionAbort.signal,
                  });
                  if (!compacted.result.compacted) {
                    await sessionManager.writeCompactionAttemptState(conversationId, {
                      fingerprint,
                      policyKey: policy.policyKey,
                      outcome: "noop",
                      updatedAt: new Date().toISOString(),
                      expiresAt: new Date(Date.now() + 30_000).toISOString(),
                    });
                    return;
                  }

                  const compactedSession = await createCompactedSessionCheckpoint(sessionManager, {
                    cwd,
                    provider,
                    model,
                    messages: compacted.messages,
                    ...checkpointMetadata(loaded, messages),
                    sourceFingerprint: fingerprint,
                    retainedMessageCount: visibleRetainedCount(
                      compacted.messages,
                      compacted.result.retainedCount,
                    ),
                  });
                  sessionPath = compactedSession.path;
                  sessionId = compactedSession.id;
                  for (const metric of turnMetrics) {
                    await sessionManager.appendTurnMetric(sessionPath, metric);
                  }
                  await subAgentManager?.rebindParentSession(sessionId);
                  messages.length = 0;
                  messages.push(...compacted.messages);
                  await sessionManager.writeCompactionAttemptState(conversationId, {
                    fingerprint,
                    policyKey: policy.policyKey,
                    outcome: "success",
                    checkpointId: compactedSession.id,
                    updatedAt: new Date().toISOString(),
                  });
                  log("INFO", "session", `Auto-compaction complete`, {
                    before: String(compacted.result.originalCount),
                    after: String(compacted.result.newCount),
                    path: sessionPath,
                  });
                } catch (error) {
                  await sessionManager
                    .writeCompactionAttemptState(conversationId, {
                      fingerprint,
                      policyKey: policy.policyKey,
                      outcome: "failed",
                      updatedAt: new Date().toISOString(),
                      expiresAt: new Date(Date.now() + 30_000).toISOString(),
                    })
                    .catch(() => {});
                  throw error;
                }
              },
            );
          } finally {
            process.off("SIGINT", onSigint);
          }
        }

        // Even if we compacted on load, the original file is the exact display history.
        initialHistory = await restoreTerminalHistory(sessionManager, loaded);
      }
    } catch (error) {
      if (requestedSession) throw error;
      // A picker selection or `continue` can still start fresh.
    }
  }

  // Create a new session file if we didn't reuse one
  if (!sessionPath) {
    const session = await sessionManager.create(cwd, provider, model);
    sessionPath = session.path;
    sessionId = session.id;
    log("INFO", "session", `New session created`, { path: sessionPath });
  }

  // Now that the session id is finalized, back /rewind with a checkpoint store.
  if (sessionId) {
    checkpointRef.current = new CheckpointStore({ sessionId, cwd });
    await subAgentManager?.hydrate(sessionId);
  }

  // Unified maintenance enforces retention first, then normalizes and archives
  // cold sessions. Fire-and-forget: startup and TUI readiness never wait for it.
  {
    const { sessionRetentionDays } = loadSavedSettings(paths.settingsFile);
    const keepPaths = sessionPath ? [sessionPath] : [];
    void liveGoalDirs(paths.agentDir)
      .then((keepCwds) =>
        sessionManager.runMaintenance({
          retentionDays: sessionRetentionDays,
          keepPaths,
          keepCwds,
          trashDir: trashFor(paths.agentDir, paths.sessionsDir),
        }),
      )
      .then((metrics) => {
        if (metrics.deletedFiles > 0 || metrics.archivedFiles > 0 || metrics.failures > 0) {
          log("INFO", "session", "Session maintenance complete", {
            deletedFiles: String(metrics.deletedFiles),
            freedMB: (metrics.deletedBytes / 1024 / 1024).toFixed(1),
            archivedFiles: String(metrics.archivedFiles),
            savedMB: (metrics.bytesSaved / 1024 / 1024).toFixed(1),
            failures: String(metrics.failures),
            retentionDays: String(sessionRetentionDays),
          });
        }
      })
      .catch(() => {});
    // Sweep recoverable full tool outputs (~/.ezcoder/tool-output/) older than 48h.
    void cleanupToolOutputs().catch(() => {});
    // ~/.ezcoder/checkpoints/<session> folders untouched for 30 days (best-effort, non-blocking).
    void pruneCheckpointSessions()
      .then(({ removed }) => {
        if (removed > 0) {
          log("INFO", "checkpoints", "Pruned old checkpoint folders", { removed: String(removed) });
        }
      })
      .catch(() => {});
    // ~/.ezcoder/diagnostics/sessions records older than 30 days (best-effort, non-blocking).
    void pruneDiagnosticsRecords()
      .then(({ removed, freedBytes }) => {
        if (removed > 0) {
          log("INFO", "diagnostics", "Pruned old diagnostics records", {
            removed: String(removed),
            freedBytes: String(freedBytes),
          });
        }
      })
      .catch(() => {});
  }

  await renderApp({
    provider,
    model,
    tools,
    webSearch: () => activeProvider !== "openai" || settings.get("networkMode") === "off",
    messages,
    version: CLI_VERSION,
    maxTokens: 16384,
    thinking: thinkingLevel,
    apiKey: creds.accessToken,
    accountId: creds.accountId,
    projectId: creds.projectId,
    cwd,
    theme: opts.theme,
    loggedInProviders,
    credentialsByProvider,
    initialPrompt: opts.initialPrompt,
    initialHistory,
    initialTurnMetrics: turnMetrics,
    sessionsDir: paths.sessionsDir,
    sessionPath,
    sessionId,
    processManager,
    subAgentManager,
    settingsFile: paths.settingsFile,
    mcpManager,
    authStorage,
    planModeRef,
    goalModeRef,
    skills,
    get checkpointStore() {
      return checkpointRef.current ?? undefined;
    },
    onNewSession: (id, sessionCwd) => {
      checkpointRef.current = new CheckpointStore({ sessionId: id, cwd: sessionCwd });
    },
    initialOverlay: opts.initialOverlay,
    idealReviewEnabled: opts.idealReviewEnabled,
    autoApprovePlans: opts.autoApprovePlans,
    rebuildToolsForCwd,
    rebuildReadTool,
    clearReadTracker,
    connectInitialMcpTools,
    planCallbacks: planToolCallbacks,
    onRuntimeStateChange: (updates) => {
      if (updates.provider) activeProvider = updates.provider;
      if (updates.model) activeModel = updates.model;
      if ("thinking" in updates) activeThinkingLevel = updates.thinking;
    },
  });

  await subAgentManager?.shutdownAll();
  closeLogger();
}

// ── Sessions ──────────────────────────────────────────────

async function runSessions(): Promise<void> {
  requireInteractiveTTY();
  clearVisibleScreen();
  const paths = await ensureAppDirs();
  initLogger(paths.logFile, { version: CLI_VERSION });
  log("INFO", "session", "Sessions selector started");

  const cwd = process.cwd();
  const selectedPath = await renderSessionSelector(paths.sessionsDir, cwd, CLI_VERSION);

  if (!selectedPath) {
    console.log(chalk.hex("#6b7280")("No session selected."));
    closeLogger();
    process.exit(0);
  }

  const saved2 = loadSavedSettings(paths.settingsFile);

  const provider: Provider = saved2.provider ?? "anthropic";

  function getDefault(p: string): string {
    if (p === "openai") return "gpt-6.2-sol";
    if (p === "gemini") return "gemini-4-hydrogen";
    if (p === "glm") return "glm-5.4";
    if (p === "moonshot") return "kimi-k3";
    if (p === "minimax") return "MiniMax-M3.1-Flash";
    if (p === "deepseek") return "deepseek-v4-pro";
    if (p === "huggingface") return "moonshotai/Kimi-K2.7-Code";
    if (p === "opencode") return "opencode/kimi-k3";
    if (p === "opencode-go") return "opencode-go/kimi-k3";
    if (p === "sakana") return "fugu";
    if (p === "xai") return "grok-4.7";
    return "claude-opus-5-6";
  }

  const model = saved2.model ?? getDefault(provider);
  const thinkingLevel: ThinkingLevel | undefined = saved2.thinkingEnabled
    ? (saved2.thinkingLevel ??
      getDefaultThinkingLevel(model, {
        baseUrl: readStoredBaseUrlSync(paths.authFile, provider),
      }))
    : undefined;

  closeLogger();

  await runInkTUI({
    provider,
    model,
    cwd,
    thinkingLevel,
    idealReviewEnabled: saved2.idealReviewEnabled,
    autoApprovePlans: saved2.autoApprovePlans,
    lspDiagnostics: saved2.lspDiagnostics,
    allowOutsideWorkspaceWrites: saved2.allowOutsideWorkspaceWrites,
    subagentMaxPerModel: saved2.subagentMaxPerModel,
    resumeSessionPath: selectedPath,
    theme: saved2.theme,
  });
}

// ── Telegram Setup ───────────────────────────────────────

async function runTelegramSetup(): Promise<void> {
  clearVisibleScreen();
  const paths = await ensureAppDirs();
  initLogger(paths.logFile, { version: CLI_VERSION });
  log("INFO", "telegram", "Telegram setup started");

  const existing = await loadTelegramConfig();

  // Banner
  console.log();
  for (const row of renderLogoBlock([
    chalk.hex("#60a5fa").bold("EZ Coder") +
      chalk.hex("#6b7280")(` v${CLI_VERSION}`) +
      chalk.hex("#6b7280")(" · By ") +
      chalk.white.bold("Nolan Grout"),
    chalk.hex("#a78bfa")("Telegram Setup"),
    chalk.hex("#6b7280")("Remote Control"),
  ])) {
    console.log(row);
  }
  console.log();

  if (existing) {
    console.log(
      chalk.hex("#6b7280")("  Current config:\n") +
        chalk.hex("#6b7280")(
          `    Bot token: ${existing.botToken.slice(0, 10)}...${existing.botToken.slice(-4)}\n`,
        ) +
        chalk.hex("#6b7280")(`    User ID:   ${existing.userId}\n`),
    );
  }

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

  try {
    // Step 1: Bot token
    console.log(
      chalk.hex("#a78bfa")("  Step 1: Bot Token\n") +
        chalk.hex("#6b7280")("    1. Open BotFather: ") +
        chalk.hex("#60a5fa").underline("https://t.me/BotFather") +
        "\n" +
        chalk.hex("#6b7280")("    2. Send /newbot and follow the prompts\n") +
        chalk.hex("#6b7280")("    3. Copy the bot token\n"),
    );

    const tokenPrompt = existing
      ? chalk.hex("#60a5fa")("  Paste bot token (enter to keep current): ")
      : chalk.hex("#60a5fa")("  Paste bot token: ");
    const tokenInput = await rl.question(tokenPrompt);
    const botToken = tokenInput.trim() || existing?.botToken;

    if (!botToken) {
      console.log(chalk.hex("#ef4444")("\n  No bot token provided. Setup cancelled."));
      return;
    }

    // Validate token format (roughly: digits:alphanumeric)
    if (!isValidBotTokenFormat(botToken)) {
      console.log(chalk.hex("#ef4444")("\n  Invalid token format. Expected: 123456789:ABCdef..."));
      return;
    }

    // Step 2: User ID
    console.log(
      chalk.hex("#a78bfa")("\n  Step 2: User ID\n") +
        chalk.hex("#6b7280")("    1. Open userinfobot: ") +
        chalk.hex("#60a5fa").underline("https://t.me/userinfobot") +
        "\n" +
        chalk.hex("#6b7280")("    2. Send any message — it replies with your numeric ID\n") +
        chalk.hex("#6b7280")("    Only this user ID can control the bot.\n"),
    );

    const userPrompt = existing
      ? chalk.hex("#60a5fa")(`  Your Telegram user ID (enter to keep ${existing.userId}): `)
      : chalk.hex("#60a5fa")("  Your Telegram user ID: ");
    const userInput = await rl.question(userPrompt);
    const userId = userInput.trim() ? parseInt(userInput.trim(), 10) : existing?.userId;

    if (!userId || isNaN(userId)) {
      console.log(chalk.hex("#ef4444")("\n  Invalid user ID. Must be a number."));
      return;
    }

    // Step 3: Verify bot token by calling getMe
    console.log(chalk.hex("#6b7280")("\n  Verifying bot token..."));

    const verifyRes = await fetch(`https://api.telegram.org/bot${botToken}/getMe`, {
      method: "POST",
    });
    const verifyData = (await verifyRes.json()) as {
      ok: boolean;
      result?: { username: string; first_name: string };
    };

    if (!verifyData.ok || !verifyData.result) {
      console.log(
        chalk.hex("#ef4444")("\n  Invalid bot token — Telegram rejected it. Check and try again."),
      );
      return;
    }

    const botName = verifyData.result.first_name;
    const botUsername = verifyData.result.username;

    // Save config
    await saveTelegramConfig({ botToken, userId });

    log("INFO", "telegram", `Telegram setup complete: @${botUsername} (user ${userId})`);

    console.log(
      chalk.hex("#4ade80")(`\n  ✓ Connected to @${botUsername} (${botName})\n`) +
        chalk.hex("#4ade80")(`  ✓ Authorized user ID: ${userId}\n`) +
        chalk.hex("#4ade80")(`  ✓ Config saved to ${paths.telegramFile}\n\n`) +
        chalk.hex("#a78bfa")("  For group chats:\n") +
        chalk.hex("#6b7280")(
          "    1. Message @BotFather → /setprivacy → select your bot → Disable\n",
        ) +
        chalk.hex("#6b7280")("    2. Add the bot to your group\n") +
        chalk.hex("#6b7280")("    3. Send /link in the group to connect it to a project\n\n") +
        chalk.hex("#60a5fa")("  To start:\n") +
        chalk.hex("#6b7280")("    cd your-project && ezcoder serve\n"),
    );
  } finally {
    rl.close();
    closeLogger();
  }
}

// ── Serve (Telegram) ─────────────────────────────────────

async function runServe(): Promise<void> {
  const { values: serveValues } = parseArgs({
    options: {
      "bot-token": { type: "string" },
      "user-id": { type: "string" },
      provider: { type: "string" },
      model: { type: "string" },
    },
    strict: true,
  });

  // Priority: CLI flags > env vars > saved config
  const saved = await loadTelegramConfig();
  const botToken =
    serveValues["bot-token"] ?? process.env.EZCODER_TELEGRAM_BOT_TOKEN ?? saved?.botToken;
  const userIdStr = serveValues["user-id"] ?? process.env.EZCODER_TELEGRAM_USER_ID;
  const userId = userIdStr ? parseInt(userIdStr, 10) : saved?.userId;

  if (!botToken || !userId || isNaN(userId)) {
    console.error(
      chalk.hex("#ef4444")("Telegram not configured.\n\n") +
        "Run " +
        chalk.hex("#60a5fa").bold("ezcoder telegram") +
        " to set up your bot token and user ID.\n\n" +
        chalk.hex("#6b7280")("Or provide manually:\n") +
        chalk.hex("#6b7280")("  ezcoder serve --bot-token TOKEN --user-id ID"),
    );
    process.exit(1);
  }

  const saved3 = loadSavedSettings();

  const paths = await ensureAppDirs();
  const authStorage = new AuthStorage(paths.authFile);
  await authStorage.load();

  const preferredProvider: Provider =
    (serveValues.provider as Provider | undefined) ?? saved3.provider ?? "anthropic";
  const { provider, model } = await resolveActiveProvider(
    authStorage,
    preferredProvider,
    serveValues.model ?? saved3.model,
  );

  const thinkingLevel: ThinkingLevel | undefined = saved3.thinkingEnabled
    ? (saved3.thinkingLevel ??
      getDefaultThinkingLevel(model, { baseUrl: authStorage.getStoredBaseUrl(provider) }))
    : undefined;

  initLogger(paths.logFile, {
    version: CLI_VERSION,
    provider,
    model,
  });

  setEstimatorModel(model);

  await runServeMode({
    provider,
    model,
    cwd: process.cwd(),
    version: CLI_VERSION,
    thinkingLevel,
    telegram: { botToken, userId },
  });
}

// ── ACP (Agent Client Protocol over stdio) ───────────────

/**
 * Serve ezcoder as an ACP agent on stdio, for editors and remote clients that
 * speak the protocol (Zed, pew2, anything from the ACP registry).
 *
 * The client spawns this process and owns its lifetime, so there is no banner,
 * no prompt and no exit of our own choosing. stdout is the protocol stream:
 * NOTHING else may write to it, which is why every diagnostic here goes to the
 * log file or stderr.
 */
async function runAcp(): Promise<void> {
  const { values: acpValues } = parseArgs({
    options: {
      provider: { type: "string" },
      model: { type: "string" },
      cwd: { type: "string" },
    },
    strict: true,
  });

  const savedAcp = loadSavedSettings();
  const paths = await ensureAppDirs();
  const authStorage = new AuthStorage(paths.authFile);
  await authStorage.load();

  const preferredProvider: Provider =
    (acpValues.provider as Provider | undefined) ?? savedAcp.provider ?? "anthropic";
  const { provider, model } = await resolveActiveProvider(
    authStorage,
    preferredProvider,
    acpValues.model ?? savedAcp.model,
  );

  const thinkingLevel: ThinkingLevel | undefined = savedAcp.thinkingEnabled
    ? (savedAcp.thinkingLevel ??
      getDefaultThinkingLevel(model, { baseUrl: authStorage.getStoredBaseUrl(provider) }))
    : undefined;

  initLogger(paths.logFile, { version: CLI_VERSION, provider, model });
  setEstimatorModel(model);

  await runAcpModeCli({
    provider,
    model,
    // ACP clients pass the project directory per session; until `session/new`
    // honours it, the process's own cwd is the project, which is exactly how a
    // client that spawns one agent per workspace already behaves.
    cwd: acpValues.cwd ?? process.cwd(),
    version: CLI_VERSION,
    thinkingLevel,
  });
}

// ── Agent Home Setup ────────────────────────────────────

interface AgentHomeConfig {
  token: string;
}

async function loadAgentHomeConfig(): Promise<AgentHomeConfig | null> {
  try {
    const raw = await fs.promises.readFile(getAppPaths().agentHomeFile, "utf-8");
    const data = JSON.parse(raw) as AgentHomeConfig;
    if (data.token) return data;
    return null;
  } catch {
    return null;
  }
}

async function saveAgentHomeConfig(config: AgentHomeConfig): Promise<void> {
  const paths = await ensureAppDirs();
  await fs.promises.writeFile(paths.agentHomeFile, JSON.stringify(config, null, 2), {
    encoding: "utf-8",
    mode: 0o600,
  });
}

async function runAgentHomeLogin(): Promise<void> {
  clearVisibleScreen();
  const paths = await ensureAppDirs();
  initLogger(paths.logFile, { version: CLI_VERSION });
  log("INFO", "agent-home", "Agent Home login started");

  const existing = await loadAgentHomeConfig();

  // Banner
  console.log();
  for (const row of renderLogoBlock([
    chalk.hex("#60a5fa").bold("EZ Coder") +
      chalk.hex("#6b7280")(` v${CLI_VERSION}`) +
      chalk.hex("#6b7280")(" \u00b7 By ") +
      chalk.white.bold("Nolan Grout"),
    chalk.hex("#a78bfa")("Agent Home Setup"),
    chalk.hex("#6b7280")("Remote Control via iOS"),
  ])) {
    console.log(row);
  }
  console.log();

  if (existing) {
    console.log(
      chalk.hex("#6b7280")("  Current config:\n") +
        chalk.hex("#6b7280")(
          `    Token:  ${existing.token.slice(0, 8)}...${existing.token.slice(-4)}\n`,
        ),
    );
  }

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

  try {
    console.log(
      chalk.hex("#a78bfa")("  Auth Token\n") +
        chalk.hex("#6b7280")(
          "    Open Agent Home iOS app \u2192 Settings \u2192 Generate SDK Token\n",
        ) +
        chalk.hex("#6b7280")("    Copy the token\n"),
    );

    const tokenPrompt = existing
      ? chalk.hex("#60a5fa")("  Auth token (enter to keep current): ")
      : chalk.hex("#60a5fa")("  Auth token: ");
    const tokenInput = await rl.question(tokenPrompt);
    const token = tokenInput.trim() || existing?.token;

    if (!token) {
      console.log(chalk.hex("#ef4444")("\n  No token provided. Setup cancelled."));
      return;
    }

    // Save config
    await saveAgentHomeConfig({ token });

    log("INFO", "agent-home", `Agent Home setup complete`);

    console.log(
      chalk.hex("#4ade80")(`\n  \u2713 Token saved`) +
        "\n" +
        chalk.hex("#4ade80")(`  \u2713 Config saved to ${paths.agentHomeFile}`) +
        "\n\n" +
        chalk.hex("#60a5fa")("  To start:\n") +
        chalk.hex("#6b7280")("    cd your-project && ezcoder agent-home\n"),
    );
  } finally {
    rl.close();
    closeLogger();
  }
}

// ── Agent Home (Run) ────────────────────────────────────

async function runAgentHome(): Promise<void> {
  const { values: ahValues } = parseArgs({
    options: {
      token: { type: "string" },
      provider: { type: "string" },
      model: { type: "string" },
    },
    strict: true,
  });

  // Priority: CLI flags > saved config
  const saved = await loadAgentHomeConfig();
  const token = ahValues.token ?? saved?.token;

  if (!token) {
    console.error(
      chalk.hex("#ef4444")("Agent Home not configured.\n\n") +
        "Run " +
        chalk.hex("#60a5fa").bold("ezcoder agent-home-login") +
        " to set up your token.\n\n" +
        chalk.hex("#6b7280")("Or provide manually:\n") +
        chalk.hex("#6b7280")("  ezcoder agent-home --token TOKEN"),
    );
    process.exit(1);
  }

  const saved4 = loadSavedSettings();

  const paths = await ensureAppDirs();
  const authStorage = new AuthStorage(paths.authFile);
  await authStorage.load();

  const preferredProvider: Provider =
    (ahValues.provider as Provider | undefined) ?? saved4.provider ?? "anthropic";
  const { provider, model } = await resolveActiveProvider(
    authStorage,
    preferredProvider,
    ahValues.model ?? saved4.model,
  );

  const thinkingLevel: ThinkingLevel | undefined = saved4.thinkingEnabled
    ? (saved4.thinkingLevel ??
      getDefaultThinkingLevel(model, { baseUrl: authStorage.getStoredBaseUrl(provider) }))
    : undefined;

  initLogger(paths.logFile, {
    version: CLI_VERSION,
    provider,
    model,
  });

  setEstimatorModel(model);

  await runAgentHomeMode({
    provider,
    model,
    cwd: process.cwd(),
    version: CLI_VERSION,
    thinkingLevel,
    agentHome: { token },
  });
}

// ── Pixel ──────────────────────────────────────────────────

// ── Helpers ────────────────────────────────────────────────

function extractText(content: string | Array<{ type: string; text?: string }>): string {
  if (typeof content === "string") return content;
  return content.flatMap((b) => (b.type === "text" && b.text ? [b.text] : [])).join("\n");
}

function restoredPromptCommandDisplayText(text: string): string | null {
  const match = matchPromptCommand(text, PROMPT_COMMANDS);
  if (!match) return null;
  return `/${match.command.name}${match.args ? ` ${match.args}` : ""}`;
}

export async function restoreTerminalHistory(
  manager: SessionManager,
  loaded: Awaited<ReturnType<SessionManager["load"]>>,
): Promise<CompletedItem[]> {
  const parents = loaded.header.parentSessionId
    ? await manager.loadCheckpointParents(loaded).catch(() => [])
    : [];
  const chain = [...parents, loaded].map(({ header, entries }) => ({
    header,
    messages: manager.getMessages(entries, header.leafId),
  }));
  const messages = parents.length
    ? reconstructCheckpointHistory(chain)
    : getRestoredMessagesForDisplay(chain[0]!.messages);
  const exact =
    !parents.length &&
    !loaded.header.leafId &&
    manager.getDisplayItems<CompletedItem>(loaded.entries);
  const items = exact && exact.length ? exact : messagesToHistoryItems(messages);
  items.push({
    kind: "info",
    text: formatRestoreInfoText(
      parents.length ? messages.length : chain[0]!.messages.length,
      messages.length,
    ),
    id: "restore-info",
  });
  return items;
}

export function messagesToHistoryItems(msgs: Message[]): CompletedItem[] {
  const items: CompletedItem[] = [];
  let id = 0;

  const pushRestoredAssistantText = (text: string) => {
    const segments = segmentDisplayText(text, []);
    if (segments.length === 0) {
      const stripped = stripDoneMarkers(text);
      if (stripped) items.push({ kind: "assistant", text: stripped, id: `restore-${id++}` });
      return;
    }
    for (const segment of segments) {
      if (segment.kind === "text") {
        const stripped = stripDoneMarkers(segment.text).trimStart();
        if (stripped) items.push({ kind: "assistant", text: stripped, id: `restore-${id++}` });
      } else {
        items.push({
          kind: "step_done",
          stepNum: segment.stepNum,
          description: segment.description,
          id: `restore-${id++}`,
        });
      }
    }
  };

  // Index tool results by toolCallId for pairing with tool calls
  const toolResults = new Map<string, { content: string; isError: boolean }>();
  for (const msg of msgs) {
    if (msg.role === "tool") {
      for (const tr of msg.content) {
        const text =
          typeof tr.content === "string"
            ? tr.content
            : tr.content
                .map((b) => (b.type === "text" ? b.text : `[image ${b.mediaType}]`))
                .join("\n");
        toolResults.set(tr.toolCallId, {
          content: text,
          isError: tr.isError ?? false,
        });
      }
    }
  }

  const roleCounts: Record<string, number> = {};
  const blockTypeCounts: Record<string, number> = {};

  for (const msg of msgs) {
    roleCounts[msg.role] = (roleCounts[msg.role] ?? 0) + 1;

    if (msg.role === "user") {
      const text = extractText(msg.content);
      if (!text) continue;
      if (text === IMPLEMENT_PLAN_PROMPT) {
        items.push({ kind: "plan_event", event: "approved", id: `restore-${id++}` });
        continue;
      }
      items.push({
        kind: "user",
        text: restoredPromptCommandDisplayText(text) ?? text,
        id: `restore-${id++}`,
      });
    } else if (msg.role === "assistant") {
      const content = msg.content;
      if (typeof content === "string") {
        if (content) pushRestoredAssistantText(content);
        continue;
      }
      for (const block of content) {
        blockTypeCounts[block.type] = (blockTypeCounts[block.type] ?? 0) + 1;
      }
      // Pair server_tool_result blocks with their server_tool_call by id
      // (both live in the same assistant message for provider-side tools).
      const serverResults = new Map<string, { resultType: string; data: unknown }>();
      for (const block of content) {
        if (block.type === "server_tool_result") {
          serverResults.set(block.toolUseId, {
            resultType: block.resultType,
            data: block.data,
          });
        }
      }
      // Walk blocks in order. Buffer consecutive text blocks into a single
      // assistant item (mirrors live rendering), and flush the buffer before
      // each tool_call / server_tool_call so chronology is preserved.
      let textBuf = "";
      const flushText = () => {
        if (textBuf) {
          pushRestoredAssistantText(textBuf);
          textBuf = "";
        }
      };
      for (const block of content) {
        switch (block.type) {
          case "text":
            if (block.text) textBuf += (textBuf ? "\n" : "") + block.text;
            break;
          case "tool_call": {
            flushText();
            const result = toolResults.get(block.id);
            if (block.name === "subagent" || block.name === "spawn_agent") {
              // One row per child: a batch spawn_agent call starts several.
              const spawned: SpawnedTaskArgs[] =
                block.name === "spawn_agent" ? spawnedTasks(block.args) : [{}];
              items.push({
                kind: "subagent_group",
                agents: spawned.map((spawn, index) => ({
                  toolCallId: spawned.length > 1 ? `${block.id}:${index}` : block.id,
                  task: String(
                    block.name === "spawn_agent"
                      ? (spawn.task_name ?? spawn.task ?? "Async agent")
                      : (block.args.task ?? "Sub-agent"),
                  ),
                  agentName: String(
                    (block.name === "spawn_agent" ? spawn.agent : block.args.agent) ?? "default",
                  ),
                  status: result?.isError ? "error" : "done",
                  toolUseCount: 0,
                  tokenUsage: { input: 0, output: 0 },
                  result: result?.content ?? "",
                  durationMs: 0,
                })),
                id: `restore-${id++}`,
              });
            } else {
              items.push({
                kind: "tool_done",
                name: block.name,
                args: block.args,
                result: result?.content ?? "",
                isError: result?.isError ?? false,
                durationMs: 0,
                id: `restore-${id++}`,
              });
            }
            break;
          }
          case "server_tool_call": {
            flushText();
            const serverResult = serverResults.get(block.id);
            items.push({
              kind: "server_tool_done",
              name: block.name,
              input: block.input,
              resultType: serverResult?.resultType ?? "",
              data: serverResult?.data ?? null,
              durationMs: 0,
              id: `restore-${id++}`,
            });
            break;
          }
          // thinking, image, raw, server_tool_result: not surfaced in restored history
        }
      }
      flushText();
    }
  }

  log("INFO", "session", "messagesToHistoryItems", {
    totalMessages: String(msgs.length),
    roleCounts: JSON.stringify(roleCounts),
    blockTypeCounts: JSON.stringify(blockTypeCounts),
    toolResultsIndexed: String(toolResults.size),
    historyItemsProduced: String(items.length),
    itemKinds: JSON.stringify(items.map((i) => i.kind)),
  });

  return items;
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === fs.realpathSync(path.resolve(process.argv[1]))
) {
  main()?.catch((err) => {
    log("ERROR", "fatal", err instanceof Error ? err.message : String(err));
    closeLogger();
    process.stderr.write(formatUserError(err) + "\n");
    process.exit(1);
  });
}
