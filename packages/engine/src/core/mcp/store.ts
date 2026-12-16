import path from "node:path";
import fs from "node:fs/promises";
import { z } from "zod";
import { getAppPaths } from "../../config.js";
import { log } from "@prestyj/core";
import type { MCPServerConfig } from "./types.js";

import {
  StoredServerEntrySchema,
  fromStoredEntry,
  parseStoredEntry,
  type MCPScope,
  type StoredServerEntry,
} from "./stored-entry.js";
export {
  fromStoredEntry,
  parseStoredEntry,
  type MCPScope,
  type StoredServerEntry,
} from "./stored-entry.js";

const HTTP_TYPES = new Set(["http", "streamablehttp", "streamable_http", "streamable-http"]);

function stringifyValues(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [
      k,
      typeof v === "number" || typeof v === "boolean" ? String(v) : v,
    ]),
  );
}

/**
 * Rewrite another app's server entry (Claude Desktop, Cursor, Windsurf, VS Code,
 * Gemini CLI…) into our stored shape: `serverUrl`/`httpUrl` → `url`, every
 * Streamable HTTP spelling → `http`, `disabled` → `enabled`. Anything that
 * isn't an object is returned untouched for `parseStoredEntry` to reject.
 */
export function normalizeForeignEntry(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const entry: Record<string, unknown> = { ...(raw as Record<string, unknown>) };
  if (typeof entry.url !== "string") {
    const alt = typeof entry.serverUrl === "string" ? entry.serverUrl : entry.httpUrl;
    if (typeof alt === "string") {
      entry.url = alt;
      if (alt === entry.httpUrl && entry.type === undefined) entry.type = "http";
    }
  }
  delete entry.serverUrl;
  delete entry.httpUrl;
  if (typeof entry.type === "string") {
    const type = entry.type.toLowerCase();
    if (HTTP_TYPES.has(type)) entry.type = "http";
    else if (type === "sse" || type === "stdio") entry.type = type;
    // Unknown spellings ("local", "remote"…): let command/url decide.
    else delete entry.type;
  }
  if (typeof entry.disabled === "boolean") {
    if (entry.enabled === undefined) entry.enabled = !entry.disabled;
    delete entry.disabled;
  }
  if (Array.isArray(entry.args)) {
    entry.args = entry.args.map((a: unknown) => (typeof a === "number" ? String(a) : a));
  }
  entry.env = stringifyValues(entry.env);
  entry.headers = stringifyValues(entry.headers);
  if (entry.env === undefined) delete entry.env;
  if (entry.headers === undefined) delete entry.headers;
  return entry;
}

/** Turn any app's server name into one we accept (letters, digits, `-`, `_`). */
export function sanitizeServerName(name: string): string {
  return name
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Validate a foreign (or our own) entry and map it to a runtime config. */
export function parseForeignServer(
  name: string,
  raw: unknown,
): { ok: true; value: MCPServerConfig } | { ok: false; error: string } {
  const safeName = sanitizeServerName(name);
  if (!safeName) return { ok: false, error: `Invalid server name "${name}".` };
  const entry = parseStoredEntry(normalizeForeignEntry(raw));
  if (!entry.ok) return { ok: false, error: `${safeName}: ${entry.error}` };
  if (entry.value.type === "sse" || entry.value.type === "http" || entry.value.url) {
    if (!entry.value.url)
      return { ok: false, error: `${safeName}: an http/sse server needs a "url".` };
  } else if (!entry.value.command) {
    return { ok: false, error: `${safeName}: the server needs a "command" or a "url".` };
  }
  return { ok: true, value: fromStoredEntry(safeName, entry.value) };
}

const McpFileSchema = z.object({
  mcpServers: z.record(z.string(), StoredServerEntrySchema).default({}),
});

export type McpFile = z.infer<typeof McpFileSchema>;

/** A loaded server config paired with the scope it came from. */
export interface ScopedServer {
  config: MCPServerConfig;
  scope: MCPScope;
}

export function globalMcpPath(): string {
  return getAppPaths().mcpFile;
}

export function projectMcpPath(cwd: string): string {
  return path.join(cwd, ".ezcoder", "mcp.json");
}

/**
 * Read + validate one mcp.json file. On missing file → empty. On malformed
 * JSON/schema → log + treat as empty (don't crash), matching SettingsManager.
 */
async function readMcpFile(filePath: string): Promise<McpFile> {
  let content: string;
  try {
    content = await fs.readFile(filePath, "utf-8");
  } catch {
    return { mcpServers: {} };
  }
  try {
    const raw: unknown = JSON.parse(content);
    return McpFileSchema.parse(raw);
  } catch (err) {
    log("WARN", "mcp", `Ignoring malformed MCP config at ${filePath}`, {
      error: err instanceof Error ? err.message : String(err),
    });
    return { mcpServers: {} };
  }
}

async function writeMcpFile(filePath: string, file: McpFile): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
  await fs.writeFile(filePath, JSON.stringify(file, null, 2) + "\n", "utf-8");
}

/** Map a runtime MCPServerConfig to the on-disk (Claude-compatible) entry. */
export function toStoredEntry(config: MCPServerConfig): StoredServerEntry {
  const entry: StoredServerEntry = {};
  if (config.url) {
    entry.type = config.transport ?? "http";
    entry.url = config.url;
    if (config.headers) entry.headers = config.headers;
    if (config.oauth) {
      // The client secret is runtime-only (see MCPServerConfig.oauth): never on disk.
      const { clientSecret: _secret, ...oauth } = config.oauth;
      if (Object.keys(oauth).length) entry.oauth = oauth;
    }
  } else if (config.command) {
    entry.type = "stdio";
    entry.command = config.command;
    if (config.args) entry.args = config.args;
    if (config.env) entry.env = config.env;
  }
  if (typeof config.timeout === "number") entry.timeout = config.timeout;
  if (typeof config.maxTotalTimeout === "number") entry.maxTotalTimeout = config.maxTotalTimeout;
  if (typeof config.enabled === "boolean") entry.enabled = config.enabled;
  if (typeof config.keepAlive === "boolean") entry.keepAlive = config.keepAlive;
  return entry;
}

/**
 * Load servers from both scopes. Project wins on name collision (global entries
 * whose name also exists in project are dropped). Each result carries its scope.
 */
export async function loadServers(cwd: string): Promise<ScopedServer[]> {
  const [globalFile, projectFile] = await Promise.all([
    readMcpFile(globalMcpPath()),
    readMcpFile(projectMcpPath(cwd)),
  ]);

  const projectNames = new Set(Object.keys(projectFile.mcpServers));
  const result: ScopedServer[] = [];

  for (const [name, entry] of Object.entries(globalFile.mcpServers)) {
    if (projectNames.has(name)) continue; // project overrides global
    result.push({ config: fromStoredEntry(name, entry), scope: "global" });
  }
  for (const [name, entry] of Object.entries(projectFile.mcpServers)) {
    result.push({ config: fromStoredEntry(name, entry), scope: "project" });
  }
  return result;
}

/**
 * Add (or overwrite) a server in the target scope's file. Rejects a duplicate
 * name within the same scope unless `overwrite` is true.
 */
export async function addServer(
  entry: MCPServerConfig,
  scope: MCPScope,
  cwd: string,
  overwrite = false,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const filePath = scope === "global" ? globalMcpPath() : projectMcpPath(cwd);
  const file = await readMcpFile(filePath);
  if (file.mcpServers[entry.name] && !overwrite) {
    return {
      ok: false,
      error: `A "${entry.name}" server already exists in ${scope} scope. Remove it first or use a different name.`,
    };
  }
  file.mcpServers[entry.name] = toStoredEntry(entry);
  await writeMcpFile(filePath, file);
  return { ok: true };
}

/** Remove a server from a scope. Returns true if it existed. */
export async function removeServer(name: string, scope: MCPScope, cwd: string): Promise<boolean> {
  const filePath = scope === "global" ? globalMcpPath() : projectMcpPath(cwd);
  const file = await readMcpFile(filePath);
  if (!file.mcpServers[name]) return false;
  delete file.mcpServers[name];
  await writeMcpFile(filePath, file);
  return true;
}

/** Look up a single server across both scopes (project wins). */
export async function getServer(name: string, cwd: string): Promise<ScopedServer | undefined> {
  const servers = await loadServers(cwd);
  return servers.find((s) => s.config.name === name);
}
