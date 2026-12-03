// Git's --show-prefix is relative to the worktree root and uses '/' on all
// platforms. Accept only a canonical relative path that a node on either OS
// can interpret without changing directories outside the clone.
export function validateSubdir(subdir: string): string {
  if (
    /[\\:]/.test(subdir) ||
    subdir.includes("\0") ||
    subdir.split("/").some((part) => !part || part === "." || part === "..")
  ) {
    throw new Error(
      `Invalid validation working directory: ${JSON.stringify(subdir)} (expected a repo-relative path)`,
    );
  }
  return subdir;
}

export function subdirFromGitPrefix(stdout: string): string | undefined {
  // Remove Git's line ending, not whitespace that is part of a directory name.
  const prefix = stdout.replace(/\r?\n$/, "");
  if (!prefix) return undefined;
  if (!prefix.endsWith("/") || prefix === "/") {
    throw new Error(`Invalid validation Git prefix: ${JSON.stringify(prefix)}`);
  }
  return validateSubdir(prefix.slice(0, -1));
}
