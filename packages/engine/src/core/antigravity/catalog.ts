import fs from "node:fs/promises";
import path from "node:path";
import {
  getAppPaths,
  getProviderCatalog,
  parseAntigravityModels,
  setProviderCatalog,
  type AntigravityConfigOption,
} from "@prestyj/core";
import { atomicWrite } from "../session-storage.js";

/**
 * agy's model list, as its ACP sessions report it (`configOptions`), cached in
 * `~/.ezcoder/agy-models.json` so the picker has it on the next start. Only a
 * session the user started ever fills it: nothing here talks to agy.
 */
interface CacheFile {
  syncedAt: number;
  /** The option list as agy reported it; parsed again on load. */
  config: readonly AntigravityConfigOption[];
}

function cacheFile(dir?: string): string {
  return path.join(dir ?? getAppPaths().agentDir, "agy-models.json");
}

function install(config: readonly AntigravityConfigOption[]): boolean {
  const rows = parseAntigravityModels(config);
  // Only the default row: agy reported no model list, so keep whatever is installed.
  if (rows.length <= 1) return false;
  const before = JSON.stringify(getProviderCatalog("antigravity") ?? null);
  return JSON.stringify(setProviderCatalog("antigravity", rows)) !== before;
}

/** Boot: install the cached list. True when it changed the listed models. */
export async function loadAgyModels(dir?: string): Promise<boolean> {
  try {
    const cached = JSON.parse(await fs.readFile(cacheFile(dir), "utf8")) as Partial<CacheFile>;
    return Array.isArray(cached.config) ? install(cached.config) : false;
  } catch {
    // No cache yet, or an unreadable one: the default row stays.
    return false;
  }
}

/** A session reported its options: install agy's model list and cache it. */
export async function saveAgyModels(
  config: readonly AntigravityConfigOption[],
  options: { dir?: string; now?: () => number } = {},
): Promise<boolean> {
  const changed = install(config);
  if (parseAntigravityModels(config).length <= 1) return changed;
  try {
    const target = cacheFile(options.dir);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await atomicWrite(
      target,
      JSON.stringify({ syncedAt: (options.now ?? Date.now)(), config } satisfies CacheFile),
    );
  } catch {
    // The list is installed for this run; the cache only helps the next start.
  }
  return changed;
}
