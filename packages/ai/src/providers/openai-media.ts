import type { StreamOptions } from "../types.js";

// Astra reads audio and samples video client-side (astra-media.ts) on both the
// public API and the ChatGPT plan route; custom endpoints never get media.
export function acceptsOpenAIMedia(
  options: Pick<StreamOptions, "provider" | "model" | "accountId" | "baseUrl">,
): boolean {
  return (
    options.provider === "openai" &&
    options.model === "gpt-6.3-astra" &&
    (!options.baseUrl ||
      options.baseUrl.replace(/\/+$/, "") ===
        (options.accountId ? "https://chatgpt.com/backend-api" : "https://api.openai.com/v1"))
  );
}
