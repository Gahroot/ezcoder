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
export const ANTIGRAVITY_WIRE_MODELS: Readonly<Record<string, string>> = {
  "gemini-3.8-flash": "gemini-3.8-flash-tiered",
  "gemini-3.6-flash": "gemini-3.6-flash-tiered",
  "gemini-3.1-pro-preview": "gemini-pro-agent",
};

export function antigravityWireModel(model: string): string | undefined {
  return ANTIGRAVITY_WIRE_MODELS[model];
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
