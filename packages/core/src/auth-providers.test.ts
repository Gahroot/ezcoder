import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { configureAppDataDir } from "./paths.js";
import type { Provider } from "@prestyj/ai";
import { getListedModels, getModelsForProvider, isModelOffered } from "./model-registry.js";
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
   * Descriptions abbreviate after the first mention ("Claude Fable 5.2, Opus 5.5"
   * — not "Claude Opus 5"), so a model counts as listed when either its full
   * registry name or that name minus its leading brand word appears.
   */
  function mentions(description: string, modelName: string): boolean {
    if (description.includes(modelName)) return true;
    const withoutBrand = modelName.split(" ").slice(1).join(" ");
    return withoutBrand.length > 0 && description.includes(withoutBrand);
  }

  it.each(AUTH_PROVIDERS.map((p) => [p.value, p.description] as const))(
    "%s lists every registered model",
    (provider, description) => {
      const models = getModelsForProvider(provider as Provider).filter(isModelOffered);
      expect(models.length, `${provider} has no registered models`).toBeGreaterThan(0);
      for (const model of models) {
        expect(mentions(description, model.name), `${provider} omits ${model.name}`).toBe(true);
      }
    },
  );

  it("names no model the registry has retired", () => {
    const retired = [
      "Fable 5,",
      "Fable 5.1",
      "Opus 5,",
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

afterEach(() => {
  vi.unstubAllEnvs();
});

function withAntigravityClient(): void {
  vi.stubEnv("EZCODER_ANTIGRAVITY_CLIENT_ID", "test-client-id");
  vi.stubEnv("EZCODER_ANTIGRAVITY_CLIENT_SECRET", "test-client-secret");
}

it("offers only the AI Studio key where no Antigravity client is set up", () => {
  vi.stubEnv("EZCODER_ANTIGRAVITY_CLIENT_ID", "");
  vi.stubEnv("EZCODER_ANTIGRAVITY_CLIENT_SECRET", "");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ez-auth-providers-"));
  configureAppDataDir(dir);
  try {
    expect(getAuthProvider("gemini")?.methods).toEqual(["apikey"]);
    expect(describeAuthMethods("gemini").map((d) => d.method)).toEqual(["apikey"]);
    expect(authPriorityNote("gemini")).toBeUndefined();
  } finally {
    configureAppDataDir(undefined);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

it("offers the Google sign-in with its risk warning, then the AI Studio key", () => {
  withAntigravityClient();
  expect(getAuthProvider("gemini")?.methods).toEqual(["oauth", "apikey"]);
  expect(getListedModels().some((m) => m.provider === "gemini")).toBe(true);
  expect(describeAuthMethods("gemini")).toEqual([
    expect.objectContaining({
      method: "oauth",
      label: "Sign in with Google (Antigravity)",
      billing: "Your Google AI plan's quota",
      requires:
        "Uses Google Antigravity's sign-in. Google may restrict or suspend accounts that use it outside Antigravity. You accept that risk.",
    }),
    expect.objectContaining({
      method: "apikey",
      label: "Google AI Studio API key",
      billing: expect.stringMatching(/developer program credits.*can cost extra/i),
    }),
  ]);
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
  it("asks for an AI Studio key for Gemini models the sign-in can't serve", () => {
    expect(requiredKeyLabel("gemini", ["gemini-api"])).toBe("Needs a Google AI Studio key");
    expect(requiredKeyLabel("gemini", ["gemini-antigravity", "gemini-api"])).toBeUndefined();
  });
  it("asks for the Google sign-in for Claude through Google", () => {
    expect(requiredKeyLabel("gemini", ["gemini-antigravity"])).toBe("Needs the Google sign-in");
  });
  it("explains Gemini's sign-in-first order", () => {
    withAntigravityClient();
    expect(authPriorityNote("gemini")).toBe(
      "Uses Google sign-in first; the Google AI Studio API key takes over when it runs out, then switches back.",
    );
  });
  it("is undefined when any of the provider's keys runs the model", () => {
    expect(requiredKeyLabel("xiaomi", ["xiaomi", "xiaomi-credits"])).toBeUndefined();
    expect(requiredKeyLabel("deepseek", ["deepseek"])).toBeUndefined();
  });
});
