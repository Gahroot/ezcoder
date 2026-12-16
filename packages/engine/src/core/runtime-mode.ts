export type GoalMode = "off" | "planner" | "setup" | "coordinator";

/**
 * True when this process is the ezcoder-app sidecar. Tauri always spawns it with
 * `GG_APP_PORT` set (even to "0"); the plain `ezcoder` CLI never sets it.
 *
 * Used to phrase user-facing notices in terms of the desktop app's UI instead
 * of TUI keybinds, and to hide TUI-only surfaces the app doesn't render.
 */
export function isGgApp(): boolean {
  return process.env.GG_APP_PORT !== undefined;
}

export function isPlanModeActive(planModeRef?: { current: boolean }): boolean {
  return planModeRef?.current === true;
}

export function getActiveGoalMode(goalModeRef?: { current: GoalMode }): GoalMode {
  return goalModeRef?.current ?? "off";
}

export function isGoalModeActive(goalModeRef?: { current: GoalMode }): boolean {
  return getActiveGoalMode(goalModeRef) !== "off";
}

// Tools that can't change the workspace or run commands. A helper agent limited
// to these may research during plan mode.
const READ_ONLY_AGENT_TOOLS: ReadonlySet<string> = new Set([
  "read",
  "grep",
  "find",
  "ls",
  "source_path",
  "web_fetch",
  "web_search",
  "steroids",
]);

/** An agent whose allow-list is all read-only tools (an empty list inherits everything). */
export function isReadOnlyAgent(agent: { readonly tools: readonly string[] } | undefined): boolean {
  return (
    agent !== undefined &&
    agent.tools.length > 0 &&
    agent.tools.every((tool) => READ_ONLY_AGENT_TOOLS.has(tool))
  );
}

/** The plan-mode refusal for a helper agent that could edit, naming the ones that may run. */
export function planModeAgentRestriction(
  toolName: string,
  agents: readonly { readonly name: string; readonly tools: readonly string[] }[],
): string {
  const allowed = agents.filter(isReadOnlyAgent).map((agent) => agent.name);
  const hint =
    allowed.length > 0
      ? ` Only read-only agents can run in plan mode: ${allowed.join(", ")}.`
      : " No read-only agents are available; research with read-only tools instead.";
  return `Error: ${toolName} is restricted in plan mode for agents that can edit or run commands.${hint}`;
}

export function planModeRestriction(toolName: string): string {
  return `Error: ${toolName} is restricted in plan mode. Use read-only tools to explore (read-only bash like git log, wc, grep is allowed), write the plan under .ezcoder/plans/, then call exit_plan for review.`;
}

export function goalModeMutationRestriction(toolName: string, mode: GoalMode): string {
  return `Error: ${toolName} is restricted in Goal ${mode} mode. Goal planner/setup/coordinator turns may only update Goal metadata and orchestration state; implementation changes must be performed by Goal workers after durable Goal setup.`;
}

export function goalModeSubagentRestriction(mode: GoalMode): string {
  return `Error: subagent is restricted in Goal ${mode} mode. Use Goal task creation through the goals tool so worker activity is durable and orchestrated.`;
}

export function goalModeBashRestriction(mode: GoalMode, background: boolean): string | null {
  if (mode === "off") return null;
  if (mode === "coordinator") {
    return "Error: bash is restricted in Goal coordinator mode. Use goals metadata actions and UI-driven verifier execution instead.";
  }
  if (background) {
    return `Error: background bash is restricted in Goal ${mode} mode. Use only cheap foreground non-mutating checks while setting up Goal metadata.`;
  }
  return null;
}
