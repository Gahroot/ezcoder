import { z } from "zod";
import type { AgentTool } from "@prestyj/agent";

const EnterPlanParams = z.object({
  reason: z.string().optional(),
});

export function createEnterPlanTool(
  onEnterPlan: (reason?: string) => boolean | void | Promise<boolean | void>,
): AgentTool<typeof EnterPlanParams> {
  return {
    name: "enter_plan",
    description:
      "Enter read-only plan mode: research, then write a plan for the user to approve. Requested changes only, never discussions.",
    parameters: EnterPlanParams,
    executionMode: "sequential",
    async execute({ reason }) {
      const entered = await onEnterPlan(reason);
      // The host can decline plan mode (e.g. during an unattended task run where
      // an approval pane would stall the loop). When declined, tell the agent to
      // skip planning and implement the task directly.
      if (entered === false) {
        return (
          "Plan mode is unavailable during a task run. Skip planning and implement " +
          "the task directly: make the code changes, verify them, and mark the task done."
        );
      }
      // The host's setPlanMode sends the full Plan Mode section; don't repeat it here.
      return "Plan mode is on. Follow the Plan Mode section.";
    },
  };
}
