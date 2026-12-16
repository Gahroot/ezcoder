import { z } from "zod";
import { readWorkbenchEvidence, type WorkbenchEvidence } from "../workbench/evidence.js";

/**
 * Workbench v2 direct-call proof, kept apart from browser proofs.
 *
 * A direct call (`workbench call`/`state`/`workflow`) runs the app's own
 * service code with no browser: functional evidence, never UI proof. It rides
 * in its own `workbench_direct_evidence` field so a reader that only knows the
 * browser proof enum (an older parent, a Fleet node on another version) never
 * sees `direct` in `workbench_evidence` and drops the whole record over it.
 */
const directEvidence = z.object({
  proof: z.literal("direct"),
  origin: z.string().max(256),
  /** Action or workflow name, when the tool reports it. */
  action: z.string().max(200).optional(),
  /** App actions behind the verdict (the engine tool's v2 field). */
  actions: z.array(z.string().max(100)).max(8).optional(),
  error: z.string().max(500).optional(),
});
export type WorkbenchDirectEvidence = z.infer<typeof directEvidence>;

/** Tool actions that execute app behaviour directly (no browser for call/state). */
export const WORKBENCH_DIRECT_ACTIONS: ReadonlySet<string> = new Set(["call", "state", "workflow"]);

const MAX_ITEMS = 8;

/** Valid direct proofs in `value`; malformed items are dropped, never the whole list. */
export function readWorkbenchDirectEvidence(value: unknown): WorkbenchDirectEvidence[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => directEvidence.safeParse(item))
    .flatMap((parsed) => (parsed.success ? [parsed.data] : []))
    .slice(-MAX_ITEMS);
}

/** Split a tool's `details.workbenchEvidence` into browser proofs and direct proofs. */
export function splitWorkbenchEvidence(value: unknown): {
  browser: WorkbenchEvidence[];
  direct: WorkbenchDirectEvidence[];
} {
  if (!Array.isArray(value)) return { browser: [], direct: [] };
  const browser: WorkbenchEvidence[] = [];
  const direct: unknown[] = [];
  for (const item of value) {
    if ((item as { proof?: unknown } | null)?.proof === "direct") direct.push(item);
    else browser.push(...readWorkbenchEvidence([item]));
  }
  return { browser: browser.slice(-MAX_ITEMS), direct: readWorkbenchDirectEvidence(direct) };
}

/** True only for a browser batch that proved a real user journey. Direct proof never counts. */
export function isUiJourneyEvidence(evidence: readonly { proof: string }[]): boolean {
  return evidence.some((item) => item.proof === "ui-journey");
}

/**
 * What a finished `workbench` tool call proves for the verification gate:
 * `passed` when a direct action produced direct proof and nothing failed,
 * `failed` when any proof failed (a failed call or expectation), otherwise
 * null (discover, batch, session, adopt… are not functional checks).
 */
export function workbenchFunctionalOutcome(
  action: unknown,
  details: unknown,
  isError: boolean,
): "passed" | "failed" | null {
  if (typeof action !== "string" || !WORKBENCH_DIRECT_ACTIONS.has(action)) return null;
  const raw = (details as { workbenchEvidence?: unknown } | null | undefined)?.workbenchEvidence;
  const items = Array.isArray(raw) ? raw : [];
  const proofs = items.map((item) => (item as { proof?: unknown } | null)?.proof);
  if (proofs.includes("failed")) return "failed";
  if (isError) return items.length > 0 ? "failed" : null;
  return readWorkbenchDirectEvidence(items).length > 0 ? "passed" : null;
}

/** The gate's check key for a direct Workbench run: same action + target re-runs supersede. */
export function workbenchCheckKey(args: Record<string, unknown>): string {
  const target = ["name", "workflow", "file", "query"]
    .map((key) => args[key])
    .find((value): value is string => typeof value === "string" && value.trim() !== "");
  return `workbench ${String(args.action)}${target ? ` ${target.trim().slice(0, 200)}` : ""}`;
}
