import { z } from "zod";
import type { MCPServerConfig } from "./types.js";

/**
 * Where a server config lives. We collapse Claude Code's three scopes
 * (local/project/user) into two:
 * - "global"  → ~/.ezcoder/mcp.json   (all EZ Coder sessions)
 * - "project" → ./.ezcoder/mcp.json   (the current project root)
 */
export type MCPScope = "global" | "project";

/**
 * On-disk entry shape. Accepts both Claude's `.mcp.json` fields
 * (`type`, `url`, `headers`, `command`, `args`, `env`, `timeout`) and our
 * extras (`enabled`, `keepAlive`, `maxTotalTimeout`) so configs are portable
 * in both directions.
 */
export const StoredServerEntrySchema = z
  .object({
    type: z.enum(["stdio", "http", "streamable-http", "sse"]).optional(),
    url: z.string().optional(),
    headers: z.record(z.string(), z.string()).optional(),
    command: z.string().optional(),
    args: z.array(z.string()).optional(),
    env: z.record(z.string(), z.string()).optional(),
    timeout: z.number().optional(),
    maxTotalTimeout: z.number().optional(),
    enabled: z.boolean().optional(),
    keepAlive: z.boolean().optional(),
    oauth: z
      .object({
        clientId: z.string().optional(),
        callbackPort: z.number().int().min(1).max(65535).optional(),
        scope: z.string().optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

export type StoredServerEntry = z.infer<typeof StoredServerEntrySchema>;

/** Validate one Claude-style server entry (e.g. the JSON in `claude mcp add-json`). */
export function parseStoredEntry(
  raw: unknown,
): { ok: true; value: StoredServerEntry } | { ok: false; error: string } {
  const parsed = StoredServerEntrySchema.safeParse(raw);
  if (parsed.success) return { ok: true, value: parsed.data };
  const issue = parsed.error.issues[0];
  const where = issue?.path.length ? ` at "${issue.path.join(".")}"` : "";
  return {
    ok: false,
    error: `The server JSON is invalid${where}: ${issue?.message ?? "bad shape"}.`,
  };
}

/** Map an on-disk entry to a runtime MCPServerConfig. */
export function fromStoredEntry(name: string, entry: StoredServerEntry): MCPServerConfig {
  const config: MCPServerConfig = { name };
  // URL transports: explicit url, or type marks it as http/sse.
  if (entry.url) {
    config.url = entry.url;
    if (entry.headers) config.headers = entry.headers;
    // Preserve an explicit transport hint so the client knows whether to try
    // Streamable HTTP or go straight to legacy SSE.
    if (entry.type === "sse") config.transport = "sse";
    else if (entry.type === "http" || entry.type === "streamable-http") config.transport = "http";
    const { clientId, callbackPort, scope } = entry.oauth ?? {};
    if (clientId || callbackPort || scope) {
      config.oauth = {
        ...(clientId ? { clientId } : {}),
        ...(callbackPort ? { callbackPort } : {}),
        ...(scope ? { scope } : {}),
      };
    }
  } else if (entry.command) {
    config.command = entry.command;
    if (entry.args) config.args = entry.args;
    if (entry.env) config.env = entry.env;
  }
  if (typeof entry.timeout === "number") config.timeout = entry.timeout;
  if (typeof entry.maxTotalTimeout === "number") config.maxTotalTimeout = entry.maxTotalTimeout;
  if (typeof entry.enabled === "boolean") config.enabled = entry.enabled;
  if (typeof entry.keepAlive === "boolean") config.keepAlive = entry.keepAlive;
  return config;
}
