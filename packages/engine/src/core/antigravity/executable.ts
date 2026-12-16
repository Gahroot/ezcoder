import { accessSync, constants, statSync } from "node:fs";
import path from "node:path";
import { ANTIGRAVITY_AUTH_KEY } from "@prestyj/core";

/** A Fleet node offers Antigravity only where agy itself is installed; its login never travels. */
export function withAgyInstalled(
  providers: string[],
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  if (!providers.includes(ANTIGRAVITY_AUTH_KEY) || findAgy(env)) return providers;
  return providers.filter((provider) => provider !== ANTIGRAVITY_AUTH_KEY);
}

export function findAgy(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const search = Object.entries(env).find(([key]) => key.toUpperCase() === "PATH")?.[1];
  const name = process.platform === "win32" ? "agy.exe" : "agy";
  for (const entry of search?.split(path.delimiter) ?? []) {
    const directory = process.platform === "win32" ? entry.replace(/^"(.*)"$/, "$1") : entry;
    // An absolute path keeps Windows from searching the selected project first.
    if (!path.isAbsolute(directory)) continue;
    const candidate = path.join(directory, name);
    try {
      accessSync(candidate, constants.X_OK);
      if (statSync(candidate).isFile()) return candidate;
    } catch {
      // Continue searching PATH.
    }
  }
  return undefined;
}
