import { describe, expect, it } from "vitest";
import type { Provider } from "@prestyj/ai";
import { getListedModels, getModelsForProvider } from "./model-registry.js";
import {
  AUTH_PROVIDERS,
  describeAuthMethods,
  getAuthProvider,
  authPriorityNote,
  requiredKeyLabel,
} from "./auth-providers.js";

/**
 * The login screen advertises each provider's models in prose. Nothing else
 * ties that prose to the registry, so a model added or retired there silently
 * leaves the login copy lying (Fable 5 lingered on the list after retirement).
 * These tests are that tie.
 */
describe("AUTH_PROVIDERS descriptions match the model registry", () => {
  /**
   * Descriptions abbreviate after the first mention ("Claude Fable 5.2, Opus 5.6"
   * — not "Claude Opus 5"), so a model counts as listed when either its full
   * registry name or that name minus its leading brand word appears.
   */
  function mentions(description: string, modelName: string): boolean {
    if (description.includes(modelName)) return true;
    const withoutBrand = modelName.split(" ").slice(1).join(" ");
    return withoutBrand.length > 0 && description.includes(withoutBrand);
  }

  // Antigravity's lineup comes from agy at runtime, so its copy can't name models.
  it.each(
    AUTH_PROVIDERS.filter((p) => p.value !== "antigravity").map(
      (p) => [p.value, p.description] as const,
    ),
  )("%s lists every registered model", (provider, description) => {
    const models = getModelsForProvider(provider as Provider);
    expect(models.length, `${provider} has no registered models`).toBeGreaterThan(0);
    for (const model of models) {
      expect(mentions(description, model.name), `${provider} omits ${model.name}`).toBe(true);
    }
  });

  it("names no model the registry has retired", () => {
    const retired = [
      "Fable 5,",
      "Fable 5.1",
      "Opus 5,",
      // EZ keeps Opus 5.5 and Sonnet 5.5 alongside 5.6, so they aren't retired here.
      "Sonnet 5,",
      "Opus 4.8",
      "Opus 4.7",
      "Opus 4.6",
      "GPT-5.4",
      "GPT-6 Sol",
      "Grok 4.4",
      // Superseded by the V2.6 series. "MiMo-V2.5" also covers the retired
      // -Pro/-Pro-UltraSpeed variants by prefix without matching V2.6 copy.
      "MiMo-V2.5",
    ];
    for (const { value, description } of AUTH_PROVIDERS) {
      for (const name of retired) {
        expect(description, `${value} still advertises ${name}`).not.toContain(name);
      }
    }
  });
});

it("offers Gemini only an AI Studio key, never a Google sign-in", () => {
  expect(getAuthProvider("gemini")?.methods).toEqual(["apikey"]);
  expect(getListedModels().some((m) => m.provider === "gemini")).toBe(true);
  expect(describeAuthMethods("gemini")).toEqual([
    expect.objectContaining({
      method: "apikey",
      label: "Google AI Studio API key",
      billing: expect.stringMatching(/developer program credits.*can cost extra/i),
    }),
  ]);
  expect(authPriorityNote("gemini")).toBeUndefined();
  expect(requiredKeyLabel("gemini", ["gemini-api"])).toBeUndefined();
});

describe("API key variants", () => {
  it("marks every variant as plan or pay-per-token, with its own storage key", () => {
    for (const p of AUTH_PROVIDERS) {
      const variants = p.apiKeyVariants ?? [];
      expect(new Set(variants.map((v) => v.key)).size, p.value).toBe(variants.length);
      for (const v of variants) {
        expect(["plan", "payg"], `${p.value}/${v.key}`).toContain(v.kind);
        expect(v.billing.length, `${p.value}/${v.key}`).toBeGreaterThan(0);
      }
    }
  });
});

describe("requiredKeyLabel", () => {
  it("names the key a credits-only model needs", () => {
    expect(requiredKeyLabel("xiaomi", ["xiaomi-credits"])).toBe("Needs an API Credits key");
  });
  it("is undefined when any of the provider's keys runs the model", () => {
    expect(requiredKeyLabel("xiaomi", ["xiaomi", "xiaomi-credits"])).toBeUndefined();
    expect(requiredKeyLabel("deepseek", ["deepseek"])).toBeUndefined();
  });
});

it("offers Antigravity only as a connection through agy", () => {
  expect(getAuthProvider("antigravity")?.methods).toEqual(["oauth"]);
  expect(describeAuthMethods("antigravity")[0]?.requires).toMatch(/agy/);
});
