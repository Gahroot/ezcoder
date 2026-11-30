import type { LocalEndpointProbe } from "@prestyj/core";
import { describe, expect, it } from "vitest";
import { chooseStartupLocalModel } from "./local-model-selection.js";

function probe(
  id: string,
  reachable: boolean,
  models: Record<string, boolean>,
): LocalEndpointProbe {
  return {
    endpoint: { id, kind: "custom", label: id, baseUrl: "http://localhost:1234/v1" },
    reachable,
    models: Object.entries(models).map(([rawId, supportsTools]) => ({
      rawId,
      endpointId: id,
      supportsTools,
      supportsThinking: false,
      supportsImages: false,
      contextWindow: 8192,
      contextWindowKnown: false,
    })),
  };
}

describe("desktop startup local model selection", () => {
  const onlyOne = [
    probe("ollama", true, { coder: true, chat: false }),
    probe("stopped", false, { coder: true }),
  ];
  const two = [...onlyOne, probe("custom", true, { coder: true })];

  it("auto-selects the one reachable tool-capable model for a local-only user", () => {
    expect(chooseStartupLocalModel(onlyOne, undefined, false)).toBe("local/ollama/coder");
    expect(chooseStartupLocalModel(onlyOne, "local/ollama/chat", false)).toBe("local/ollama/coder");
  });

  it("never picks arbitrarily or replaces an authenticated cloud model", () => {
    expect(chooseStartupLocalModel(two, undefined, false)).toBeUndefined();
    expect(chooseStartupLocalModel(onlyOne, undefined, true)).toBeUndefined();
    expect(
      chooseStartupLocalModel([probe("ollama", true, { chat: false })], undefined, false),
    ).toBeUndefined();
  });

  it("preserves an eligible saved choice even when another model or provider is available", () => {
    expect(chooseStartupLocalModel(two, "local/custom/coder", false)).toBe("local/custom/coder");
    expect(chooseStartupLocalModel(two, "local/custom/coder", true)).toBe("local/custom/coder");
  });
});
