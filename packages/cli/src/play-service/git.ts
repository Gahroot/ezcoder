import { execFile } from "node:child_process";

/**
 * git for the Play service: argv arrays only (no shell), no prompts, bounded
 * output. Rejects with git's stderr on a non-zero exit.
 */
export function playGit(
  cwd: string,
  args: readonly string[],
  options: { timeoutMs?: number } = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      [...args],
      {
        cwd,
        timeout: options.timeoutMs ?? 60_000,
        maxBuffer: 16 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" },
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error) {
          const detail = String(stderr || error.message).trim();
          reject(new Error(`git ${args[0] ?? ""} failed: ${detail}`));
        } else resolve(String(stdout));
      },
    );
  });
}
