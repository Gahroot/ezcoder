import path from "node:path";
import fs from "node:fs/promises";
import { z } from "zod";
import { getAppPaths } from "../../config.js";
import { log } from "@prestyj/core";
import type { MCPServerConfig } from "./types.js";

import {
  StoredServerEntrySchema,
  fromStoredEntry,
  type MCPScope,
  type StoredServerEntry,
} from "./stored-entry.js";
export {
  fromStoredEntry,
  parseStoredEntry,
  type MCPScope,
  type StoredServerEntry,
} from "./stored-entry.js";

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
    if (config.oauth) entry.oauth = config.oauth;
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
