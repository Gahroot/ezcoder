import type { ThinkingLevel } from "../types.js";
import { getEnvironment } from "../utils/env.js";

/**
 * Google Antigravity's Code Assist backend. A Gemini credential stored with
 * this base URL is the Antigravity sign-in; the transport routes on it.
 */
export const ANTIGRAVITY_BASE_URL = "https://daily-cloudcode-pa.googleapis.com";

// Google gates the model catalogue on the IDE version in the User-Agent; raise
// it to Antigravity's product.json `ideVersion` when models go missing.
export const ANTIGRAVITY_DEFAULT_VERSION = "2.5.5";

/**
 * Registry model id → Antigravity wire id. Only ids with evidence are listed;
 * a model missing here is never sent over the Antigravity route.
 */
// Verified live 2026-12-07: the sign-in lists and answers `gemini-4-hydrogen-sonar` (1M in,
// 64K out, images and video) and 404s `gemini-4-neon` / `gemini-4-carbon`. It also serves
// Anthropic's Claude Opus / Sonnet 5.5 (1M in, 128K out, tools and images) as
// `claude-{opus,sonnet}-5-5-{low,medium,high}`.
export const ANTIGRAVITY_WIRE_MODELS: Readonly<Record<string, string>> = {
  "gemini-4-hydrogen": "gemini-4-hydrogen-sonar",
  "google-claude-opus-5-5": "claude-opus-5-5",
  "google-claude-sonnet-5-5": "claude-sonnet-5-5",
};

// Claude's thinking is picked by a `-low/-medium/-high` wire suffix; Google ignores thinkingConfig for it.
const LEVELED_WIRE_MODELS: ReadonlySet<string> = new Set(["claude-opus-5-5", "claude-sonnet-5-5"]);
const WIRE_LEVELS = ["low", "medium", "high"] as const;

function wireLevel(thinking: ThinkingLevel | undefined): (typeof WIRE_LEVELS)[number] {
  if (thinking === "medium") return "medium";
  if (thinking === undefined || thinking === "low") return "low";
  return "high";
}

export function antigravityWireModel(model: string, thinking?: ThinkingLevel): string | undefined {
  const wire = ANTIGRAVITY_WIRE_MODELS[model];
  if (!wire || !LEVELED_WIRE_MODELS.has(wire)) return wire;
  return `${wire}-${wireLevel(thinking)}`;
}

/** True when the thinking level travels in the wire model id, not in thinkingConfig. */
export function antigravityThinkingInModelId(model: string): boolean {
  const wire = ANTIGRAVITY_WIRE_MODELS[model];
  return wire !== undefined && LEVELED_WIRE_MODELS.has(wire);
}

/** True when the account's Antigravity catalogue serves `model` (every thinking level, if leveled). */
export function antigravityCatalogueHas(catalogue: readonly string[], model: string): boolean {
  const wire = ANTIGRAVITY_WIRE_MODELS[model];
  if (!wire) return false;
  if (!LEVELED_WIRE_MODELS.has(wire)) return catalogue.includes(wire);
  return WIRE_LEVELS.every((level) => catalogue.includes(`${wire}-${level}`));
}

export function antigravityVersion(): string {
  return getEnvironment()?.EZCODER_ANTIGRAVITY_VERSION?.trim() || ANTIGRAVITY_DEFAULT_VERSION;
}

/** The IDE's own format, `antigravity/<version> <os>/<arch>`, with Go-style names. */
export function antigravityUserAgent(
  platform: string = (globalThis as { process?: { platform?: string } }).process?.platform ??
    "linux",
  arch: string = (globalThis as { process?: { arch?: string } }).process?.arch ?? "x64",
): string {
  const os = platform === "win32" ? "windows" : platform;
  const cpu = arch === "x64" ? "amd64" : arch === "ia32" ? "386" : arch;
  return `antigravity/${antigravityVersion()} ${os}/${cpu}`;
}
