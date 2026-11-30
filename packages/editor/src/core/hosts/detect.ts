import { spawnSync } from "node:child_process";
import { platform } from "node:os";
import type { HostName } from "../../types.js";

export interface DetectedHost {
  name: HostName;
  displayName: string;
  /** Process name(s) we matched against. */
  matched: string[];
}

/** Resolve takes precedence if both editors are running. */
export function detectHost(): DetectedHost {
  const os = platform();
  const windows = os === "win32";
  const none: DetectedHost = { name: "none", displayName: "No NLE detected", matched: [] };
  if (!windows && os !== "darwin" && os !== "linux") return none;
  const result = windows
    ? spawnSync("tasklist", ["/FO", "CSV", "/NH"], { encoding: "utf8" })
    : spawnSync("ps", ["-axo", "comm,args"], { encoding: "utf8" });
  if (result.status !== 0 || !result.stdout) return none;
  const listing = result.stdout.toLowerCase();
  // tasklist's first CSV field is the image name. Don't match helper processes
  // or an incidental "resolve" elsewhere in the row.
  const images = new Set(Array.from(listing.matchAll(/^"([^"\r\n]+)",/gm), (m) => m[1]));
  const hits = (names: string[]) =>
    names.filter((name) =>
      windows ? images.has(name.toLowerCase()) : listing.includes(name.toLowerCase()),
    );
  const resolve = hits(windows ? ["Resolve.exe"] : ["DaVinci Resolve.app", "DaVinci Resolve"]);
  if (resolve.length) return { name: "resolve", displayName: "DaVinci Resolve", matched: resolve };
  const premiere = hits(
    windows ? ["Adobe Premiere Pro.exe"] : ["Adobe Premiere Pro", "Premiere Pro", "Adobe Premiere"],
  );
  if (premiere.length)
    return { name: "premiere", displayName: "Adobe Premiere Pro", matched: premiere };
  return none;
}
