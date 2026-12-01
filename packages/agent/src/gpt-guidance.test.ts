import { describe, expect, it } from "vitest";
import type { Message } from "@prestyj/ai";
import {
  GPT_PERSISTENCE_GUIDANCE,
  endsOnCommentary,
  isGptModel,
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
