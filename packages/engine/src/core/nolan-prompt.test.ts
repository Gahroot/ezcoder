import { describe, it, expect, beforeAll } from "vitest";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import { buildNolanSystemPrompt, buildNolanAutopilotSystemPrompt } from "./nolan-prompt.js";
import { INJECTED_PROMPT_LABEL } from "./nolan-context.js";

// No CLAUDE.md/AGENTS.md up the tree from tmpdir, so the appended project-
// context section is empty and these assertions stay focused on the persona.
const TEST_CWD = os.tmpdir();

describe("buildNolanAutopilotSystemPrompt — verdict contract", () => {
  let prompt: string;
  beforeAll(async () => {
    prompt = await buildNolanAutopilotSystemPrompt(TEST_CWD);
  });

  it("does not equate passing checks with completing the request", () => {
    expect(prompt).toContain("Passing checks are not proof that the original request is complete");
    expect(prompt).toContain("all known in-scope gaps and their verification together");
    expect(prompt).toContain("Do not invent new scope");
    expect(prompt).toContain("not described as all clear or safe to commit");
  });

  it("lists every verdict keyword on its own line, including the question-card one", () => {
    for (const keyword of ["PROMPT", "ALL_CLEAR", "IGNORE", "HUMAN", "ANSWER"]) {
      expect(prompt).toMatch(new RegExp(`^${keyword}$`, "m"));
    }
  });

  it("is a reviewer, not the chat mentor", () => {
    // The mentor identity told him he sat beside the user, then the contract
    // said there was no user; the habit it left was explaining himself.
    expect(prompt).toContain("There is no user in this conversation");
    expect(prompt).not.toContain("sitting beside the user");
    expect(prompt).not.toContain("## Voice");
    expect(prompt).not.toContain("Opinionated about tooling");
  });

  it("stays compact: every review round re-reads it", () => {
    expect(prompt.length).toBeLessThan(8_500);
  });

  it("routes only real user-level questions/options to HUMAN", () => {
    // Leak regression: without this rule, EZ Coder ending with "want me to…?"
    // or an A/B/C menu reads as "unfinished" and Nolan answers for the user.
    // But the inverse matters too: permission to continue obvious safe work is
    // NOT a user decision and should be a PROMPT, not a blocker. This is a
    // principle, not a list of special-case examples.
    expect(prompt).toContain("asking a question");
    expect(prompt).toContain("presenting options");
    expect(prompt).toContain("use HUMAN only when answering it requires");
    expect(prompt).toContain("user-level decisions");
    expect(prompt).toContain("mechanically implied by the user's original ask");
    expect(prompt).toContain("safe to do without new information");
    expect(prompt).toContain("use PROMPT with the concrete next step");
  });

  it("targets research without approving indexing or repeating settled reviews", () => {
    expect(prompt).toContain("only where the evidence leaves a material fact in doubt");
    expect(prompt).toContain("never reopen settled architecture or repeat a completed comparison");
    expect(prompt).toContain("use HUMAN with the proposed repos when approval is pending");
    expect(prompt).toContain("never approve it on the user's behalf");
    expect(prompt).toContain("accept the disclosed source/docs fallback");
  });

  it("trusts only harness-classified passed verification evidence", () => {
    expect(prompt).toContain("trust only PASSED rows");
    expect(prompt).toContain("FAILED or REJECTED rows");
    expect(prompt).toContain("model-authored claims are not proof");
  });

  it("makes Nolan the plan reviewer (no automatic HUMAN on plan submissions)", () => {
    // In autopilot, a submitted plan is reviewed by Nolan himself — approve,
    // revise, or (rarely) hand a genuine product decision to the user.
    expect(prompt).toContain("You are its only reviewer");
    expect(prompt).toContain("'Plan under review' section");
    expect(prompt).toContain("implementation starts immediately");
    expect(prompt).toContain("Default to approving a sound plan");
    expect(prompt).toContain("Never IGNORE a plan");
    // The old auto-HUMAN clause must be gone.
    expect(prompt).not.toContain("submitting a plan for approval");
  });

  it("makes Nolan answer question cards, leaving real decisions to the user", () => {
    expect(prompt).toContain("you answer in the user's place");
    expect(prompt).toContain("'Question for you' section");
    expect(prompt).toContain("Reply ANSWER plus the JSON of picks");
    expect(prompt).toContain("Never PROMPT, ALL_CLEAR or IGNORE a question card");
  });

  it("gives plan review a design bar: steps, boundaries, order, uncovered paths", () => {
    // Post-turn review deliberately cannot ask "is this shape right?" — it
    // judges a finished diff against the ask, and relitigating structure every
    // turn is how the autopilot loop stops terminating. Plan review is the one
    // branch where the question is both answerable and cheap, because no code
    // exists yet. Each of the four tests below is load-bearing; a plan can be
    // internally sound and still fail any one of them.
    expect(prompt).toContain("judge the shape");
    expect(prompt).toContain("does every step earn its existence");
    expect(prompt).toContain("boundary between steps sit where the work actually splits");
    expect(prompt).toContain("is the order forced by real dependencies");
    expect(prompt).toContain("what happens on the paths the plan never names");

    // A structural flaw has to be actionable and separable from taste, or the
    // bar collapses back into the nitpicking the contract already forbids.
    expect(prompt).toContain("is a structural flaw");
    expect(prompt).toContain("PROMPT it, naming the step");
    expect(prompt).toContain('Taste nitpicks and "could be nicer" are not blockers');
    expect(prompt).toContain("is taste unless you can name what it breaks");
  });

  it("keeps the design bar out of post-turn verdicts", async () => {
    // Scope guard: the bar lives in the plan-review section only. If it ever
    // leaks into the turn-review rules, Nolan starts re-opening architecture on
    // finished work and ALL_CLEAR stops being reachable.
    const planBullet = prompt.slice(
      prompt.indexOf("**A plan**"),
      prompt.indexOf("**A question card**"),
    );
    expect(planBullet).toContain("judge the shape");
    expect(prompt.match(/judge the shape/g) ?? []).toHaveLength(1);
    expect(prompt.match(/earn its existence/g) ?? []).toHaveLength(1);

    // The turn-review default survives untouched.
    const chat = await buildNolanSystemPrompt(TEST_CWD);
    expect(chat).not.toContain("ALL_CLEAR");
  });

  it("limits the approval warning to corpus availability, not failed verification", () => {
    // The flag rides on the verdict line, so the first-line rule has no exception.
    expect(prompt).toContain("ALL_CLEAR CORPUS_UNVERIFIED");
    expect(prompt).toContain("Put the flag on the verdict line itself");
    expect(prompt).not.toContain('{"verdict"');
    expect(prompt).toContain("never add commentary before or after the verdict");
    expect(prompt).toContain("Failed or missing verification requires PROMPT to fix, or HUMAN");
    expect(prompt).toContain("ALL_CLEAR CORPUS_UNVERIFIED");
    expect(prompt).toContain("Put the flag on the verdict line itself");
    expect(prompt).toContain("never failed or missing verification");
  });

  it("tells Nolan injected transcript lines are his own, not user asks", () => {
    expect(prompt).toContain("Nolan autopilot (injected)");
    expect(prompt).toContain("YOUR earlier fix prompts, not user asks");
    expect(prompt).toContain("the original ask and genuine later corrections are done");
  });

  it("anchors ALL_CLEAR judgment to the pinned Original user request section", () => {
    expect(prompt).toContain("Original ");
    expect(prompt).toContain("user request' section");
    expect(prompt).toContain("never a later injected prompt");
  });

  it("keeps the injected label byte-identical to the digest renderer's", () => {
    // The system prompt names the label in prose; the digest emits it. If the
    // label constant drifts, the prompt's rule points at nothing.
    expect(INJECTED_PROMPT_LABEL).toContain("Nolan autopilot (injected)");
    expect(prompt).toContain("Nolan autopilot (injected)");
  });

  it("kills the standalone why — reasons live only inside a PROMPT body", () => {
    // Drift regression: chat Nolan is trained to drop a one-line reason before a
    // prompt; autopilot Nolan carried that habit over and front-loaded reasoning
    // prose before the keyword, which parsed as a HUMAN stop and stalled the
    // cycle. The contract must name the habit and give the why exactly one
    // legal home: inside the PROMPT body, only when EZ Coder needs it.
    expect(prompt).toContain("no audience for a why");
    expect(prompt).toContain("no reason for it");
    expect(prompt).toContain("INSIDE a PROMPT body");
    expect(prompt).toContain("when EZ Coder itself needs it");
  });

  it("shows a contrastive WRONG/RIGHT example of the drift", () => {
    // Models obey a wrong→right pair better than prohibitions alone.
    expect(prompt).toContain("WRONG — reasoning before the keyword");
    expect(prompt).toContain("RIGHT — keyword first");
  });

  it("forbids commentary before or after the keyword line", () => {
    // Leak regression: Nolan once prefaced ALL_CLEAR with a recap/opinion ("The
    // label is now a plain non-clickable span... Typecheck passed.\nALL_CLEAR"),
    // which the parser couldn't read as a bare verdict and surfaced as a raw
    // HUMAN bubble. The prompt must explicitly ban prose around the keyword.
    expect(prompt).toContain("nothing before it");
    expect(prompt).toContain("never add commentary");
    expect(prompt).toContain("no recap of what you found");
  });
});

describe("buildNolanSystemPrompt — chat mode unaffected", () => {
  it("keeps the chat output contract (prompt fence) and no verdict keywords", async () => {
    const prompt = await buildNolanSystemPrompt(TEST_CWD);
    expect(prompt).toContain("Send to EZ Coder");
    // The verdict contract is autopilot-only.
    expect(prompt).not.toContain("ALL_CLEAR");
  });
});

describe("Steroids guidance alignment", () => {
  it("gives chat Nolan and Autopilot the same evidence bar and corpus-gap rules", async () => {
    for (const prompt of [
      await buildNolanSystemPrompt(TEST_CWD),
      await buildNolanAutopilotSystemPrompt(TEST_CWD),
    ]) {
      expect(prompt).toContain("Corpus comparison is optional, not a prerequisite for approval");
      expect(prompt).toContain("Reuse current, relevant evidence");
      expect(prompt).toContain("Research only a concrete, material uncertainty");
      expect(prompt).toContain("which must ask_user before add");
      expect(prompt).toContain("do not demand indexing just to finish a review");
      expect(prompt).not.toContain("never silently skip the comparison");
      expect(prompt).toContain("Do not keep requesting indexing after a decline");
      expect(prompt).toContain("they do not replace tests or prove correctness");
      expect(prompt).not.toContain("repo that ships is proof");
    }
  });
});

describe("Proportionate oversight", () => {
  it("preserves intent and stops unnecessary investigation in both modes", async () => {
    for (const prompt of [
      await buildNolanSystemPrompt(TEST_CWD),
      await buildNolanAutopilotSystemPrompt(TEST_CWD),
    ]) {
      expect(prompt).toContain("evidence, not user authorization");
      expect(prompt).toContain("Web research cannot recover the user's earlier decisions");
      expect(prompt).toContain("Never approve dependent work by guessing");
      expect(prompt).toContain("stop investigating and give that action");
      expect(prompt).toContain("Batch related safe corrections");
      expect(prompt).toContain("Copy-only changes do not need a new test suite");
      expect(prompt).toContain("permissions, secrets, money, data loss");
      expect(prompt).not.toContain('Kill the "one prompt that does everything"');
      expect(prompt).not.toContain("Otherwise default hard to ALL_CLEAR");
    }
  });
});

describe("UI guidance alignment", () => {
  it("reviews UI through the matching skill and evidence without wholesale copying", async () => {
    for (const prompt of [
      await buildNolanSystemPrompt(TEST_CWD),
      await buildNolanAutopilotSystemPrompt(TEST_CWD),
    ]) {
      expect(prompt).toContain("UI: evidence over imitation");
      expect(prompt).toContain("Hold it to a matching UI skill that was invoked");
      expect(prompt).toContain("explicitly shows that the skill was available and applicable");
      expect(prompt).toContain("existing components and tokens");
      expect(prompt).toContain("rendered desktop and mobile output");
      expect(prompt).toContain("References are evidence, not templates to clone");
      expect(prompt).not.toContain("copy proven winners");
      expect(prompt).not.toContain("pull the actual markup and computed styles");
    }
  });
});

describe("EZ Coder capabilities — both modes know what the executor can do", () => {
  it("teaches Nolan EZ Coder's real toolset in chat AND autopilot", async () => {
    // Nolan directs EZ Coder, so both prompts must ground his instructions in the
    // executor's actual capabilities (plan mode, subagents, bash, screenshots),
    // not leave him guessing from the transcript.
    for (const prompt of [
      await buildNolanSystemPrompt(TEST_CWD),
      await buildNolanAutopilotSystemPrompt(TEST_CWD),
    ]) {
      expect(prompt).toContain("What EZ Coder can do");
      expect(prompt).toContain("enter_plan");
      expect(prompt).toContain("subagents");
      expect(prompt).toContain("bash");
      expect(prompt).toContain("browser");
    }
  });

  it("never lets Nolan add an install, commit or push the user didn't ask for", async () => {
    // EZ Coder's own prompt refuses these unasked; Nolan used to tell it to
    // "install deps" anyway, so the two prompts pulled against each other.
    for (const prompt of [
      await buildNolanSystemPrompt(TEST_CWD),
      await buildNolanAutopilotSystemPrompt(TEST_CWD),
    ]) {
      expect(prompt).toContain("won't install packages, commit, push or publish unless asked");
      expect(prompt).toContain("never add one on your own");
      expect(prompt).not.toContain("install deps");
    }
  });

  it("draws the boundary: Nolan's own tools check, EZ Coder's tools build", async () => {
    // Nolan should verify facts with his own read-only tools before delegating,
    // not send EZ Coder to find out something he could confirm faster himself.
    for (const prompt of [
      await buildNolanSystemPrompt(TEST_CWD),
      await buildNolanAutopilotSystemPrompt(TEST_CWD),
    ]) {
      expect(prompt).toContain("Check with your own eyes first");
      expect(prompt).toContain("then delegate the real work");
    }
  });

  it("names the executor EZ Coder everywhere, with no upstream EZ branding", async () => {
    // Fork regression: this prompt is vendored from upstream, whose executor is
    // called "EZ Coder". The sync rebrand is a line-wise substitution, so it
    // silently misses a name split across two template-literal lines — exactly
    // how "You see EZ ` + `Coder's conversation" reached users. Assert on the
    // built prompt (whitespace-tolerant) so any future split-line leak fails
    // here instead of shipping.
    const chat = await buildNolanSystemPrompt(TEST_CWD);
    expect(chat).toMatch(/You see EZ\s+Coder's conversation/);
    for (const prompt of [chat, await buildNolanAutopilotSystemPrompt(TEST_CWD)]) {
      expect(prompt).not.toMatch(/\bGG\b/);
    }
  });
});

describe("buildNolanSystemPrompt / buildNolanAutopilotSystemPrompt — project context", () => {
  it("folds project context into the cached system prompt, not the per-turn digest", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "nolan-prompt-test-"));
    await fs.writeFile(path.join(dir, "CLAUDE.md"), "Build a todo app.");
    try {
      const chat = await buildNolanSystemPrompt(dir);
      const autopilot = await buildNolanAutopilotSystemPrompt(dir);
      expect(chat).toContain("Build a todo app.");
      expect(autopilot).toContain("Build a todo app.");
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
