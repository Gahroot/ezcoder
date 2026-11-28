import { describe, expect, it } from "vitest";
describe("formatCommandError (fleet-style commands)", () => {
  it("keeps a node's own 500 message instead of a provider rewrite", async () => {
    const { formatCommandError } = await import("./error-handler.js");
    const err = Object.assign(
      new Error("groot-pc: npm install -g @prestyj/cli@5.39.1 failed: EACCES"),
      {
        status: 500,
      },
    );
    const text = formatCommandError(err);
    expect(text).toContain("npm install -g @prestyj/cli@5.39.1 failed: EACCES");
    expect(text).not.toMatch(/provider server error/i);
  });

  it("doesn't turn a machine's auth refusal into `ezcoder login`", async () => {
    const { formatCommandError } = await import("./error-handler.js");
    const err = Object.assign(new Error("node box rejected our token; pair again"), {
      status: 401,
    });
    expect(formatCommandError(err)).toContain("rejected our token; pair again");
  });
});
