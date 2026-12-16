import path from "node:path";
import { stripExtendedLengthPrefix } from "@prestyj/engine/internal/core/encode-cwd.js";
import { shellQuote } from "@prestyj/engine/internal/core/persistent-shell.js";
import type { SessionManager } from "@prestyj/engine/internal/core/session-manager.js";
import { CliStartupError } from "../utils/error-handler.js";

/** Explicit CLI resume must never fall back to `continue` or a new session. */
export async function loadRequestedResume(manager: SessionManager, requested: string, cwd: string) {
  const sessionPath = await manager.findAnyById(requested, cwd);
  const location = sessionPath ? await manager.getSessionLocation(sessionPath) : null;
  if (!sessionPath || !location?.cwd) {
    throw new CliStartupError(
      `Session ${JSON.stringify(requested)} not found. Run "ezcoder sessions" to browse sessions in this folder.`,
    );
  }

  const project = stripExtendedLengthPrefix(location.cwd);
  if (path.relative(stripExtendedLengthPrefix(cwd), project) !== "") {
    const quote =
      process.platform === "win32"
        ? (value: string) => `'${value.replace(/'/g, "''")}'`
        : shellQuote;
    const folder = quote(project);
    const changeDirectory =
      process.platform === "win32" ? `Set-Location -LiteralPath ${folder}` : `cd -- ${folder}`;
    throw new CliStartupError(
      `Session ${JSON.stringify(requested)} belongs to project folder ${folder}.\n` +
        `Run ${process.platform === "win32" ? "in PowerShell" : "from your shell"}:\n` +
        `  ${changeDirectory}\n` +
        `  ezcoder --resume ${quote(location.id)}`,
    );
  }

  try {
    return await manager.load(sessionPath, { canonical: true });
  } catch (cause) {
    throw new CliStartupError(
      `Could not read session ${JSON.stringify(requested)}. It may have been removed or damaged.`,
      { cause },
    );
  }
}
