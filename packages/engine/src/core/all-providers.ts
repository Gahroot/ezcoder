import type { Provider } from "@prestyj/ai";

/** Every provider the app lists, in display order. */
export const ALL_PROVIDERS: Provider[] = [
  // US
  "anthropic",
  "openai",
  "gemini",
  // Google's plan, only through the agy harness
  "antigravity",
  "xai",
  // China
  "moonshot",
  "glm",
  "minimax",
  "xiaomi",
  "deepseek",
  // Open-community gateway, before the provider-agnostic one
  "huggingface",
  // OpenCode Console: the Go subscription, then pay-as-you-go
  "opencode-go",
  "opencode",
  // Japan, then provider-agnostic gateway last
  "sakana",
  "openrouter",
];
