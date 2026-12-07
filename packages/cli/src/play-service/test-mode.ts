import fs from "node:fs";
import {
  palsuText,
  palsuToolCall,
  registerPalsuProvider,
  type AssistantMessage,
  type Message,
} from "@prestyj/ai";

/**
 * Play's end-to-end test mode: captains and coders of the Play service run on
 * the scripted `palsu` provider, so a plan, file edits, commits, a risky
 * `git push` and evidence reports happen deterministically. Honoured ONLY when
 * `EZ_PLAY_TEST=1` and `EZ_PLAY_TEST_SCRIPT=<file.json>` are both set; see
 * docs/play-service.md ("Test mode").
 *
 * Responses are chosen from the conversation itself (not a shared queue), so
 * a captain and several coders can run at once:
 * - a coder (its first message is a Play job prompt) runs its job key's
 *   `steps` in order, one tool call per model turn, then answers `final`;
 * - a captain answers its planning turn with `propose_plan` (the script's
 *   plan), then `captain.reply`; a turn whose message contains a
 *   `captain.turns[].when` runs that turn's steps, then its reply; any other
 *   turn gets "Noted.".
 * Placeholders in step args and the plan: {{objectiveId}}, {{proposalId}},
 * {{worktree}}, {{branch}}, {{jobKey}} (coders only).
 */

export const PLAY_TEST_ENV = "EZ_PLAY_TEST";
export const PLAY_TEST_SCRIPT_ENV = "EZ_PLAY_TEST_SCRIPT";
/** A real model id so registry lookups succeed; palsu ignores it. */
export const PLAY_TEST_MODEL = { provider: "palsu" as const, model: "claude-sonnet-5" };
/** A fake sign-in for the scripted provider (written to the test HOME's auth.json). */
export const PLAY_TEST_CREDENTIALS = {
  accessToken: "play-test",
  refreshToken: "play-test",
  expiresAt: Date.UTC(2100, 0, 1),
};

export interface PlayTestStep {
  tool: string;
  args: Record<string, unknown>;
}

/** A scripted captain turn: on a user message containing `when`, run `steps`, then `reply`. */
export interface PlayTestCaptainTurn {
  when: string;
  steps: PlayTestStep[];
  reply?: string;
}

export interface PlayTestScript {
  captain: {
    plan: { summary: string; jobs: Record<string, unknown>[] };
    reply?: string;
    /** Other scripted turns, first match wins (e.g. request_scope once the plan is authorized). */
    turns?: PlayTestCaptainTurn[];
  };
  /** By job key; "*" for any other job. */
  coders: Record<string, { steps: PlayTestStep[]; final?: string }>;
}

function textOf(m: Message): string {
  const c = (m as { content: unknown }).content;
  if (typeof c === "string") return c;
  if (!Array.isArray(c)) return "";
  return c
    .map((p: { type?: string; text?: string }) => (p.type === "text" ? (p.text ?? "") : ""))
    .join("");
}

function fill(value: unknown, vars: Record<string, string>): unknown {
  if (typeof value === "string")
    return value.replace(/\{\{(\w+)\}\}/g, (m, k: string) => vars[k] ?? m);
  if (Array.isArray(value)) return value.map((v) => fill(v, vars));
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v, vars)]));
  return value;
}

const PLANNING = "Plan this objective now with propose_plan";
const JOB_PROMPT = "# Play job:";

/** The scripted response for one model call. */
export function playTestResponse(script: PlayTestScript, messages: Message[]): AssistantMessage {
  const jobAt = messages.findIndex((m) => m.role === "user" && textOf(m).includes(JOB_PROMPT));
  if (jobAt >= 0) {
    const prompt = textOf(messages[jobAt]!);
    const branch = /^Branch: (\S+)/m.exec(prompt)?.[1] ?? "";
    const vars: Record<string, string> = {
      branch,
      jobKey: branch.split("/").pop() ?? "",
      objectiveId: /^Play-Objective: (\S+)/m.exec(prompt)?.[1] ?? "",
      proposalId: /^DAVE-Objective: (\S+)/m.exec(prompt)?.[1] ?? "",
      worktree: /^Work in this git worktree: (.+)$/m.exec(prompt)?.[1]?.trim() ?? "",
    };
    const coder = script.coders[vars.jobKey!] ?? script.coders["*"];
    const done = messages.slice(jobAt + 1).filter((m) => m.role === "assistant").length;
    const step = coder?.steps[done];
    if (step) {
      return palsuToolCall(step.tool, fill(step.args, vars) as Record<string, unknown>);
    }
    return palsuText(
      String(fill(coder?.final ?? `Job ${vars.jobKey} done; evidence reported.`, vars)),
    );
  }
  const lastUser = messages.reduce((n, m, i) => (m.role === "user" ? i : n), -1);
  if (lastUser < 0) return palsuText("Noted.");
  const text = textOf(messages[lastUser]!);
  const done = messages.slice(lastUser + 1).filter((m) => m.role === "assistant").length;
  if (text.includes(PLANNING)) {
    if (done === 0) {
      return palsuToolCall("propose_plan", script.captain.plan as Record<string, unknown>);
    }
    return palsuText(script.captain.reply ?? "Plan proposed; it waits for the operator.");
  }
  const turn = script.captain.turns?.find((t) => text.includes(t.when));
  if (turn) {
    const step = turn.steps[done];
    if (step) return palsuToolCall(step.tool, step.args);
    return palsuText(turn.reply ?? "Done.");
  }
  return palsuText("Noted.");
}

/** Parse and check a test script. */
export function parsePlayTestScript(raw: string): PlayTestScript {
  const s = JSON.parse(raw) as PlayTestScript;
  if (!s || typeof s !== "object") throw new Error("script must be an object");
  if (!s.captain?.plan || !Array.isArray(s.captain.plan.jobs))
    throw new Error("captain.plan.jobs is required");
  if (!s.coders || typeof s.coders !== "object") throw new Error("coders is required");
  for (const t of s.captain.turns ?? []) {
    if (typeof t.when !== "string" || !t.when || !Array.isArray(t.steps))
      throw new Error("captain.turns need when and steps");
  }
  for (const [key, c] of Object.entries(s.coders)) {
    if (!Array.isArray(c.steps)) throw new Error(`coders.${key}.steps must be an array`);
    for (const step of c.steps) {
      if (typeof step.tool !== "string" || typeof step.args !== "object")
        throw new Error(`coders.${key}: each step needs tool and args`);
    }
  }
  return s;
}

let installed: PlayTestScript | null | undefined;

/**
 * The test script when test mode is on (and the palsu provider registered to
 * play it), else null. Both env vars are required; a bad script throws.
 */
export function playTestMode(env: NodeJS.ProcessEnv = process.env): PlayTestScript | null {
  if (installed !== undefined) return installed;
  const file = env[PLAY_TEST_SCRIPT_ENV];
  if (env[PLAY_TEST_ENV] !== "1" || !file) {
    installed = null;
    return null;
  }
  const script = parsePlayTestScript(fs.readFileSync(file, "utf8"));
  registerPalsuProvider({
    defaultResponse: (messages) => playTestResponse(script, messages),
  });
  installed = script;
  return script;
}
