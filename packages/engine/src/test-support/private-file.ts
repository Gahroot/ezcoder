import fs from "node:fs";
import path from "node:path";

/**
 * Assert a file (or folder) written for the user's eyes only. POSIX: the
 * exact mode (0600 files, 0700 folders). Windows has no POSIX modes: Node
 * reports 0o666/0o444 and privacy comes from the profile folder's inherited
 * ACL, so assert what Windows does guarantee instead: the right kind of
 * entry, writable by its owner, and no atomic-write temp file left beside it.
 */
export function expectPrivateEntry(
  target: string,
  expect: (value: unknown) => { toBe: (v: unknown) => void; toEqual: (v: unknown) => void },
  mode: 0o600 | 0o700 = 0o600,
): void {
  const stat = fs.statSync(target);
  expect(mode === 0o700 ? stat.isDirectory() : stat.isFile()).toBe(true);
  if (process.platform === "win32") {
    expect(stat.mode & 0o200).toBe(0o200);
    const dir = mode === 0o700 ? target : path.dirname(target);
    expect(fs.readdirSync(dir).filter((name) => name.endsWith(".tmp"))).toEqual([]);
    return;
  }
  expect(stat.mode & 0o777).toBe(mode);
}
