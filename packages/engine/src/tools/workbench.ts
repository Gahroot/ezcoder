import type { AgentTool } from "@prestyj/agent";
import { z } from "zod";
import { inspectWorkbenchProject } from "../workbench/discovery.js";
import { compactWorkbenchResult, runWorkbenchBatch } from "../workbench/run.js";
import { WORKBENCH_JOURNEY_EXAMPLE, type WorkbenchEvidence } from "../workbench/evidence.js";
import { isPlanModeActive, planModeRestriction } from "../core/runtime-mode.js";

const params = z.object({
  action: z.enum(["discover", "batch"]),
  url: z
    .string()
    .optional()
    .describe(
      "Actual running dev origin on this agent’s machine; for Fleet, start the app inside this worker or job",
    ),
  batch: z
    .string()
    .max(262_144)
    .optional()
    .describe(`JSON example — replace labels with your app’s: ${WORKBENCH_JOURNEY_EXAMPLE}`),
});

export function createWorkbenchTool(
  cwd: string,
  planModeRef?: { current: boolean },
): AgentTool<typeof params> {
  return {
    name: "workbench",
    description:
      "Work on a running local dev web app. Discover framework, dev origin hints and named UI actions. Batch real UI open/click/fill/press/select/assert/inspect/snapshot/screenshot/diagnostics steps in a fresh browser. No fixture or API bypass. Assert visible outcomes, then use browser or EZ EYES for independent verification when needed.",
    parameters: params,
    executionMode: "sequential",
    timeoutMs: 90_000,
    async execute(args, context) {
      if (args.action === "batch" && isPlanModeActive(planModeRef))
        return planModeRestriction("workbench batch");
      const { catalog, info } = await inspectWorkbenchProject(cwd);
      if (args.action === "discover") return JSON.stringify(info);
      if (!args.url || !args.batch) throw new Error("Workbench batch needs url and batch JSON.");
      const signal = AbortSignal.any([context.signal, AbortSignal.timeout(75_000)]);
      const result = await runWorkbenchBatch({
        url: args.url,
        input: JSON.parse(args.batch) as unknown,
        catalog,
        signal,
      });
      const failure = result.steps.find((step) => !step.ok);
      const screenshots = result.steps.flatMap((step) => {
        if (!step.ok || step.op !== "screenshot") return [];
        return [(step.result as { path: string }).path];
      });
      if (result.failureEvidence?.screenshot)
        screenshots.unshift(result.failureEvidence.screenshot.path);
      const evidence: WorkbenchEvidence = {
        proof: result.proof,
        origin: new URL(args.url).origin,
        ...(failure?.error && { error: failure.error }),
        screenshots: screenshots.slice(0, 4),
      };
      return {
        content: [{ type: "text", text: JSON.stringify(compactWorkbenchResult(result)) }],
        details: { workbenchEvidence: [evidence] },
      };
    },
  };
}
