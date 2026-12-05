import { describe, expect, it } from "vitest";
import type { Message } from "@prestyj/ai";
import {
  GPT_PERSISTENCE_GUIDANCE,
  endsOnCommentary,
  isGptModel,
  reportsDeferredWork,
  withGptGuidance,
} from "./gpt-guidance.js";

describe("gpt guidance", () => {
  const history: Message[] = [
    { role: "system", content: "sys" },
    { role: "user", content: "go" },
  ];

  it("detects GPT on any provider", () => {
    expect(isGptModel("openai", "gpt-6.2-sol")).toBe(true);
    expect(isGptModel("openrouter", "openai/gpt-5.4")).toBe(true);
    expect(isGptModel("anthropic", "claude-opus-5")).toBe(false);
    expect(isGptModel("moonshot", "kimi-k3")).toBe(false);
  });

  it("appends persistence guidance for GPT without mutating history", () => {
    const out = withGptGuidance(history, "openai", "gpt-6.2-sol");
    expect(out[0]).toEqual({ role: "system", content: `sys\n\n${GPT_PERSISTENCE_GUIDANCE}` });
    expect(history[0]).toEqual({ role: "system", content: "sys" });
    expect(withGptGuidance(history, "anthropic", "claude-opus-5")).toBe(history);
  });

  it("flags replies that close on a commentary note", () => {
    expect(
      endsOnCommentary({
        role: "assistant",
        content: [{ type: "text", text: "a", phase: "commentary" }],
      }),
    ).toBe(true);
    expect(
      endsOnCommentary({
        role: "assistant",
        content: [{ type: "text", text: "a", phase: "final_answer" }],
      }),
    ).toBe(false);
    expect(endsOnCommentary({ role: "assistant", content: "a" })).toBe(false);
  });
});

describe("GPT deferred work", () => {
  const implementation: Message = {
    role: "user",
    content:
      "The old parser drops quoted names. Can you fix the parser and run the regression tests?",
  };

  it.each([
    "The fix is in place.\nNext up: run the regression tests.",
    "The fix is in place.\nNext up\n\n- Run the regression tests.",
    "I reproduced the issue.\n## Next up:\n- Fix the parser",
    "The fix is in place.\n\n**Verification:** Not run.",
    "Regression tests were not run.",
    "I didn’t run the parser's regression tests.",
    "The fix is not yet verified.",
    "The parser change is in place.\n\n**Still to do:**\n- Run the regression tests.",
  ])("recognizes actionable implementation follow-through: %s", (content) => {
    expect(reportsDeferredWork({ role: "assistant", content }, implementation)).toBe(true);
  });

  it.each([
    "How do I implement a parser fix?",
    "Please give me a plan. Implement the parser fix would be the first step.",
    "Fix the parser, but don't run tests.",
    "Review only. Also verify what paths the parser hits.",
  ])("does not infer execution from advice or explicitly excluded actions: %s", (content) => {
    expect(
      reportsDeferredWork(
        { role: "assistant", content: "I still need to run the tests." },
        { role: "user", content },
      ),
    ).toBe(false);
  });

  it.each([
    "The regression tests passed.\nNext up: rewrite the tokenizer.",
    "Tests passed.\nNext steps: add a new benchmark.",
    "All requested work is complete.\nNext up: run a separate load test.",
    "Optional follow-up:\nNext up: run the full benchmark suite.",
    "I haven't run into any issues with the tests.",
    "Next up: run the tests. I need you to grant access to the runner.",
    "Verification: not run.\nCan I use the shared staging account?",
    "> Still to do: run the tests",
    "Example status format:\n```text\nNext up: run the tests.\n```",
  ])("ignores suggestions, blockers, and examples: %s", (content) => {
    expect(reportsDeferredWork({ role: "assistant", content }, implementation)).toBe(false);
  });

  it("does not use an earlier progress note to override a later final answer", () => {
    expect(
      reportsDeferredWork(
        {
          role: "assistant",
          content: [
            { type: "text", phase: "commentary", text: "I still need to run the tests." },
            { type: "text", phase: "final_answer", text: "All 12 parser tests passed." },
          ],
        },
        implementation,
      ),
    ).toBe(false);
  });
});
