import { describe, expect, it } from "vitest";
import { autoUpdateAllowed } from "./auto-update-policy.js";

const run = (...args: string[]) => autoUpdateAllowed(["node", "cli.js", ...args]);

describe("autoUpdateAllowed", () => {
  it("never updates a Fleet machine's own processes in the background", () => {
    expect(run("node", "serve")).toBe(false);
    expect(run("node", "serve", "--data-dir", "/x", "--bind", "100.1.2.3")).toBe(false);
    expect(run("goals", "run", "--headless", "/goal")).toBe(false);
    expect(run("--json")).toBe(false);
  });

  it("still updates ordinary runs", () => {
    expect(run()).toBe(true);
    expect(run("fleet", "nodes")).toBe(true);
    expect(run("goals", "list")).toBe(true);
  });
});
