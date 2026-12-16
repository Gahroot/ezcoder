import type { ModelInfo } from "./model-registry.js";

/**
 * Google's Antigravity plan, reached only through the unmodified `agy` harness
 * over ACP (Google's Additional Terms). agy holds its own Google login, so
 * auth.json keeps only a marker, never a token.
 */
export const ANTIGRAVITY_AUTH_KEY = "antigravity";
export const ANTIGRAVITY_AUTH_MARKER = { via: "agy" } as const;

export function isAntigravityAuthMarker(value: unknown): boolean {
  return (value as { via?: unknown } | null | undefined)?.via === ANTIGRAVITY_AUTH_MARKER.via;
}

/** Runs whatever model agy itself has selected; the only row before agy has reported its list. */
export const ANTIGRAVITY_DEFAULT_MODEL_ID = "antigravity/default";

const PREFIX = "antigravity/";

/** Our id for one of agy's model choices (namespaced: agy reuses Gemini's own ids). */
export function antigravityModelId(value: string): string {
  return `${PREFIX}${value}`;
}

/** agy's model option value for our id; undefined for the default row and foreign ids. */
export function antigravityModelValue(modelId: string): string | undefined {
  if (!modelId.startsWith(PREFIX) || modelId === ANTIGRAVITY_DEFAULT_MODEL_ID) return undefined;
  const value = modelId.slice(PREFIX.length);
  return value.length > 0 ? value : undefined;
}

/** Shared limits: agy manages its own context, so these only size EZ Coder's display. */
function row(id: string, name: string): ModelInfo {
  return {
    id,
    name,
    provider: "antigravity",
    contextWindow: 1_048_576,
    maxOutputTokens: 65_536,
    supportsThinking: false,
    supportsImages: false,
    supportsVideo: false,
    costTier: "medium",
    // agy sets its own thinking level; EZ Coder's ladder doesn't apply.
    maxThinkingLevel: "low",
  };
}

export const ANTIGRAVITY_DEFAULT_MODEL: ModelInfo = row(
  ANTIGRAVITY_DEFAULT_MODEL_ID,
  "Antigravity (agy's model)",
);

/** One ACP session config option, as agy reports it on `session/new` / `session/load`. */
export interface AntigravityConfigOption {
  id: string;
  name: string;
  category: string;
  currentValue: string;
  options: { value: string; name: string }[];
}

/**
 * Registry rows for agy's model option. Always keeps the default row first, so
 * a session saved on it resolves even when agy's list changes.
 */
export function parseAntigravityModels(config: readonly AntigravityConfigOption[]): ModelInfo[] {
  const option =
    config.find((entry) => entry.category === "model") ?? config.find((e) => e.id === "model");
  const seen = new Set<string>([ANTIGRAVITY_DEFAULT_MODEL_ID]);
  const rows: ModelInfo[] = [ANTIGRAVITY_DEFAULT_MODEL];
  for (const choice of option?.options ?? []) {
    if (typeof choice.value !== "string" || typeof choice.name !== "string") continue;
    const value = choice.value.trim();
    if (!value || value.length > 200 || /[\s\0]/.test(value)) continue;
    const id = antigravityModelId(value);
    if (seen.has(id)) continue;
    seen.add(id);
    rows.push(row(id, `${choice.name.trim() || value} (Antigravity)`));
  }
  return rows;
}
