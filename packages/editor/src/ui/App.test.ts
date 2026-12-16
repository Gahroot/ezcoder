import { describe, expect, it } from "vitest";
import { composeStatusLabel, formatAgentError, parseModelSelection } from "./App.js";

describe("parseModelSelection", () => {
  it("parses shared ModelSelector provider:model values", () => {
    expect(parseModelSelection("openai:gpt-5.5")).toEqual({
      provider: "openai",
      model: "gpt-5.5",
    });
  });

  it("keeps bare model ids for backward compatibility", () => {
    expect(parseModelSelection("claude-sonnet-5")).toEqual({ model: "claude-sonnet-5" });
  });

  it("rejects malformed selector values", () => {
    expect(parseModelSelection("")).toBeUndefined();
    expect(parseModelSelection("openai:")).toBeUndefined();
    expect(parseModelSelection(":gpt-5.5")).toBeUndefined();
  });
});

describe("formatAgentError", () => {
  it("turns run errors into recoverable UI text", () => {
    expect(formatAgentError(new Error("permission_error"))).toContain("Agent request failed");
    expect(formatAgentError(new Error("permission_error"))).toContain("/model");
  });
});

describe("editor host status", () => {
  const host = { name: "resolve", displayName: "DaVinci Resolve", available: true };
  it("distinguishes file-only, process detection, and a verified timeline", () => {
    expect(composeStatusLabel({ ...host, name: "none" }, null)).toMatch(/file-only/i);
    expect(composeStatusLabel({ ...host, available: false }, null)).toMatch(
      /file-only.*scripting unavailable/i,
    );
    expect(composeStatusLabel(host, null)).toContain("No verified timeline");
    expect(
      composeStatusLabel(host, {
        name: "Rough cut",
        fps: 24,
        durationFrames: 48,
        clips: 1,
        markers: 0,
      }),
    ).toContain("Rough cut (24 · 2s · 1 clip)");
  });
});
