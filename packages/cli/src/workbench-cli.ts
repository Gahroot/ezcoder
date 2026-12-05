#!/usr/bin/env node
import { runWorkbench } from "./cli/workbench.js";

// A cold Workbench command should not load the terminal UI, model registry or agent runtime.
try {
  await runWorkbench();
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
