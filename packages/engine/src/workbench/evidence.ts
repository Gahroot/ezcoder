import { z } from "zod";

export const WORKBENCH_JOURNEY_EXAMPLE = JSON.stringify({
  steps: [
    { op: "open", path: "/" },
    { op: "click", target: { role: "button", name: "Save" } },
    { op: "assert", target: { text: "Saved", exact: true } },
  ],
});

const workbenchEvidence = z.object({
  // `direct` (v2): an app action ran through the attested Workbench runtime. Functional evidence,
  // never UI-journey evidence. Older readers only knew the other five values.
  proof: z.enum([
    "failed",
    "direct",
    "direct-assisted",
    "ui-journey",
    "ui-assertion",
    "observation",
  ]),
  /** v2: app actions behind a `direct` (or failed direct) verdict. */
  actions: z.array(z.string().max(100)).max(8).optional(),
  origin: z.string().max(256),
  error: z.string().max(500).optional(),
  screenshots: z.array(z.string().max(1024)).max(4),
});
export type WorkbenchEvidence = z.infer<typeof workbenchEvidence>;

export function readWorkbenchEvidence(value: unknown): WorkbenchEvidence[] {
  const parsed = z.array(workbenchEvidence).max(8).safeParse(value);
  return parsed.success ? parsed.data : [];
}
