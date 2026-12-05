import { parseArgs } from "node:util";
import { WORKBENCH_JOURNEY_EXAMPLE } from "@prestyj/engine/internal/workbench/evidence.js";
import {
  compactWorkbenchResult,
  runWorkbenchBatch,
} from "@prestyj/engine/internal/workbench/run.js";
import {
  inspectWorkbenchProject,
  readWorkbenchJSON,
  readWorkbenchFile,
} from "@prestyj/engine/internal/workbench/discovery.js";

const HELP = `EZ Coder Workbench — drive a running app through its real UI.

  ezcoder workbench discover
  ezcoder workbench batch --url http://127.0.0.1:5173 [--file steps.json] [--artifacts DIR] [--compact] [--require-journey]

With no --file, batch takes JSON on stdin. Replace these example labels with your app’s:
  ${WORKBENCH_JOURNEY_EXAMPLE}
--require-journey exits nonzero unless proof is ui-journey, even if every step ran successfully.
UI: open, click, fill, press, select, assert (visible), inspect, snapshot, screenshot, diagnostics.
Name reusable UI actions in .ezcoder/workbench.json. Fixture and domain steps need --allow-direct;
those steps can never turn a batch into independent UI proof. See the Workbench guide in the EZ Coder repository.
Each batch uses a fresh browser context. Use the app’s actual listening origin, not an unverified discovery hint.
For Fleet, start the isolated dev app and run this CLI inside the same worker or job.
Loopback is local to the execution environment. Never use production credentials.`;
export async function runWorkbench(args = process.argv.slice(2)): Promise<void> {
  const [command, ...options] = args;
  if (
    !command ||
    ["help", "-h", "--help"].includes(command) ||
    (["batch", "discover"].includes(command) &&
      options.length === 1 &&
      ["-h", "--help"].includes(options[0]!))
  ) {
    process.stdout.write(`${HELP}\n`);
    return;
  }
  const { values } = parseArgs({
    args: options,
    options: {
      url: { type: "string" },
      file: { type: "string" },
      compact: { type: "boolean" },
      artifacts: { type: "string" },
      "allow-direct": { type: "boolean" },
      "require-journey": { type: "boolean" },
    },
  });
  const { info, catalog } = await inspectWorkbenchProject(process.cwd());
  if (command === "discover" && !options.length) {
    process.stdout.write(`${JSON.stringify(info)}\n`);
    return;
  }
  if (command !== "batch" || !values.url) {
    throw new Error("Use ezcoder workbench discover or ezcoder workbench batch --url ORIGIN.");
  }
  if (values.file === undefined && process.stdin.isTTY)
    throw new Error("Pipe batch JSON or use --file.");
  const input =
    values.file === undefined
      ? await readWorkbenchJSON(process.stdin)
      : await readWorkbenchFile(values.file);
  const result = await runWorkbenchBatch({
    url: values.url,
    input,
    catalog,
    allowDirect: values["allow-direct"],
    artifactRoot: values.artifacts,
    signal: AbortSignal.timeout(75_000),
  });
  process.stdout.write(
    `${JSON.stringify(values.compact ? compactWorkbenchResult(result) : result)}\n`,
  );
  if (!result.ok || (values["require-journey"] && result.proof !== "ui-journey")) {
    process.exitCode = 1;
    if (result.ok) process.stderr.write(`Expected real UI journey proof; got ${result.proof}.\n`);
  }
}
