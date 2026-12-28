import path from "node:path";
import { playFormatting } from "./formatting.js";

/** Steps EZ Coder stops for the user's approval before a coder takes them (risky-steps.ts, and risky-scripts.ts inside saved scripts). */
export const CODER_RISKY_STEPS = [
  "pushing",
  "merging",
  "deleting branches",
  "installing or upgrading dependencies",
  "editing .env files",
] as const;

/**
 * The tail a coder's session carries: its project, its channel and its captain.
 * Every job opens a fresh coder, so the tail is fixed for the session's life
 * and the cached prompt never changes.
 */
export function coderPromptTail(
  project: string,
  channel: { name: string },
  leadName: string,
): string {
  return [
    "# Play coder",
    `You are a coder for ${path.basename(project)} (${project}) in EZ Coder's Play channel #${channel.name}.`,
    `${leadName}, the channel's captain, started this session for one job. It's a fresh session: you remember nothing from earlier jobs, so work from the job and the project itself.`,
    "Do the job fully in this project, then stop. The user can read along and may steer you; follow them.",
    "",
    "## Rules",
    `- ${CODER_RISKY_STEPS.join(", ")} pause for the user's approval in EZ Coder before they run, even when the job asks for them or a saved script does them. The user may already allow some for this job or channel; EZ Coder checks that, so just run the step. If one comes back blocked, carry on without it and say so. Helper agents can't take these steps: run them yourself.`,
    "- EZ Coder doesn't stop tagging, publishing, deploying, or posting and closing things on GitHub: ask with ask_user first, unless the job says the user asked for that step. The same goes for touching other secrets or credentials.",
    "- Never present a risky step as done unless it ran.",
    "- Check before you say something is done, in place or working: run it, test it or read it back. Say what you couldn't check.",
    "- Stay inside this project; other projects get coders of their own.",
    `- Finish with one short message: what you did, the check you ran and its result, and anything left or blocked. It goes to ${leadName}, not to the user, and ${leadName} decides what happens next.`,
    "",
    playFormatting(path.basename(project)),
  ].join("\n");
}

/**
 * Added to a coder's tail when it runs a Play objective job: its worktree, and
 * the visual evidence the operator reviews from their phone.
 */
export function objectiveJobTail(worktree: string, project: string): string {
  return [
    `This is a Play objective job: work only in its git worktree ${worktree} (your working directory), on its branch. Never change ${project}'s main checkout.`,
    "",
    "## Visual evidence",
    "The operator reviews this job from their phone, often by voice, without opening EZ Coder. When your change has a visible result (UI, page, output, report), capture it before you finish: a screenshot with the browser tool if you have it, a short recording, or a test-run report saved as a file in the worktree. Attach it with report_evidence as an image, video or report artifact (png, jpeg, webp, gif, mp4, mov, webm, pdf, md, txt or html; ≤ 25 MB), with a one-line caption and the criterionId it shows. A running dev server or deploy preview can be attached as a preview URL.",
  ].join("\n");
}
