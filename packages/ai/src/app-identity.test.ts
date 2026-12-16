import { afterEach, describe, expect, it } from "vitest";
import { configureAppIdentity, getAppIdentity, resetAppIdentity } from "./app-identity.js";
import { formatChatError } from "./chat-error.js";
import { EZCoderAIError, ProviderError, formatError } from "./errors.js";

afterEach(() => resetAppIdentity());

describe("app identity", () => {
  it("defaults to EZ Coder", () => {
    expect(getAppIdentity()).toEqual({
      name: "EZ Coder",
      userAgent: "ezcoder (+https://github.com/Gahroot/ezcoder)",
    });
    expect(formatError(new Error("boom")).headline).toBe("EZ Coder hit an unexpected error.");
  });

  it("puts a configured name in error messages", () => {
    configureAppIdentity({ name: "Acme" });
    expect(getAppIdentity().userAgent).toMatch(/^ezcoder/);

    const bug = formatError(new EZCoderAIError("boom"));
    expect(bug.source).toBe("app");
    expect(bug.headline).toBe("Acme hit an unexpected error.");
    expect(bug.guidance).toContain("Acme bug");

    const provider = formatError(new ProviderError("openai", "overloaded", { statusCode: 529 }));
    expect(provider.guidance).toContain("not a Acme issue");
    expect(JSON.stringify(provider)).not.toContain("EZ Coder");

    const chat = formatChatError(new ProviderError("openai", "requires a newer version of codex"));
    expect(chat.headline).toBe("Acme needs an update");
  });
});
