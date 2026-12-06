import { accessSync, constants, statSync } from "node:fs";
import path from "node:path";

export function findAntigravity(env: NodeJS.ProcessEnv = process.env): string | undefined {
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
