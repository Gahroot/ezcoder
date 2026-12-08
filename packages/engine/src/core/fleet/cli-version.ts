import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

let cachedVersion: string | undefined;

// The desktop app's bundled sidecar ships no @prestyj/cli package.json; its bundler
// bakes the version in here instead (ezcoder-app/scripts/bundle-sidecar.mjs).
declare const __EZ_CLI_VERSION__: string | undefined;

/**
 * Version of the installed @prestyj/cli. The engine is its own package now, so
 * walking up from here may not pass through the CLI's folder: at each level
 * also look for a sibling `cli` package (packages/cli in the monorepo,
 * node_modules/@prestyj/cli when hoisted) and a nested
 * node_modules/@prestyj/cli.
 */
export function installedCliVersion(): string {
  if (cachedVersion) return cachedVersion;
  if (typeof __EZ_CLI_VERSION__ === "string" && __EZ_CLI_VERSION__) {
    return (cachedVersion = __EZ_CLI_VERSION__);
  }
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 10; i++) {
    for (const file of [
      path.join(dir, "package.json"),
      path.join(dir, "cli", "package.json"),
      path.join(dir, "node_modules", "@prestyj", "cli", "package.json"),
    ]) {
      try {
        const m = JSON.parse(fs.readFileSync(file, "utf8")) as { name?: string; version?: string };
        if (m.name === "@prestyj/cli" && m.version) return (cachedVersion = m.version);
      } catch {
        // keep looking
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return (cachedVersion = "0.0.0");
}
