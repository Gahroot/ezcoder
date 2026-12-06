import { spawn } from "node:child_process";
import { findAntigravity } from "./executable.js";

export async function runAntigravityTerminal(args: string[]): Promise<void> {
  if (args.length === 1 && args[0] === "help") {
    process.stdout.write(
      "Usage: ezcoder antigravity\nLaunch the official Antigravity CLI (agy) on PATH in the current project.\n",
    );
    return;
  }
  if (args.length) throw new Error("Usage: ezcoder antigravity");
  const executable = findAntigravity();
  if (!executable)
    throw new Error("Could not find Antigravity CLI. Install it and add agy to PATH.");
  await new Promise<void>((resolve, reject) => {
    const child = spawn(executable, [], { stdio: "inherit", shell: false });
    child.once("error", () =>
      reject(new Error("Could not launch Antigravity CLI. Install it and add agy to PATH.")),
    );
    child.once("exit", (code, signal) => {
      process.exitCode = code ?? (signal === "SIGINT" ? 130 : signal === "SIGTERM" ? 143 : 1);
      resolve();
    });
  });
}
