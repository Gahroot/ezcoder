import { describe, expect, it } from "vitest";
import { acceptsOpenAIMedia } from "./openai-media.js";

describe("acceptsOpenAIMedia", () => {
  it("accepts GPT-6.3 Astra on the public API and the ChatGPT plan route", () => {
    expect(acceptsOpenAIMedia({ provider: "openai", model: "gpt-6.3-astra" })).toBe(true);
    expect(
      acceptsOpenAIMedia({
        provider: "openai",
        model: "gpt-6.3-astra",
        baseUrl: "https://api.openai.com/v1/",
      }),
    ).toBe(true);
    expect(
      acceptsOpenAIMedia({
        provider: "openai",
        model: "gpt-6.3-astra",
        accountId: "acct",
        baseUrl: "https://chatgpt.com/backend-api",
      }),
    ).toBe(true);
  });

  it.each([
    { provider: "openai", model: "gpt-6.2-sol" },
    { provider: "openai", model: "gpt-6.2-astra" },
    { provider: "openai", model: "gpt-6.3-astra", baseUrl: "https://proxy.example/v1" },
    {
      provider: "openai",
      model: "gpt-6.3-astra",
      accountId: "acct",
      baseUrl: "https://api.openai.com/v1",
    },
    { provider: "openrouter", model: "gpt-6.3-astra" },
  ] as const)("rejects %o", (route) => {
    expect(acceptsOpenAIMedia(route)).toBe(false);
  });
});
