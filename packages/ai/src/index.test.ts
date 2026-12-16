import { afterEach, describe, expect, it } from "vitest";
import * as ai from "./index.js";

afterEach(() => ai.resetAppIdentity());

describe("package entry", () => {
  it("never sends the stored no-key marker to a local endpoint", () => {
    expect(ai.localBearerKey(ai.LOCAL_NO_API_KEY)).toBeUndefined();
    expect(ai.localBearerKey(undefined)).toBeUndefined();
    expect(ai.localBearerKey("")).toBeUndefined();
    expect(ai.localBearerKey("sk-real")).toBe("sk-real");
  });

  it("serves the Responses-Lite family check", () => {
    for (const model of ["gpt-5.6-terra", "gpt-6-mini", "gpt-6.1-terra"]) {
      expect(ai.usesResponsesLite(model)).toBe(true);
    }
    for (const model of ["gpt-5.5", "gpt-6", "claude-sonnet-5"]) {
      expect(ai.usesResponsesLite(model)).toBe(false);
    }
  });

  it("lets an app set its own identity and restore the default", () => {
    const fallback = ai.getAppIdentity();
    ai.configureAppIdentity({ name: "Acme" });
    expect(ai.getAppIdentity().name).toBe("Acme");
    ai.resetAppIdentity();
    expect(ai.getAppIdentity()).toEqual(fallback);
  });

  it("keeps the subscription-route identity EZ Coder's sign-ins rely on", () => {
    const exported = Object.keys(ai);
    // Claude subscription sign-in and the ChatGPT plan via the Codex route
    // (incl. generate_image) still need these.
    for (const kept of ["getClaudeCliUserAgent", "CODEX_CLIENT_VERSION", "EZ_CODER_USER_AGENT"]) {
      expect(exported).toContain(kept);
    }
    expect(ai.getAppIdentity().userAgent).toBe(ai.EZ_CODER_USER_AGENT);
  });
});
