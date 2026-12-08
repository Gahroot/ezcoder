import { describe, expect, it } from "vitest";
import {
  isUiJourneyEvidence,
  readWorkbenchDirectEvidence,
  splitWorkbenchEvidence,
  workbenchCheckKey,
  workbenchFunctionalOutcome,
} from "./workbench-proof.js";

const origin = "http://127.0.0.1:3000";
const journey = { proof: "ui-journey", origin, screenshots: [] };
const direct = { proof: "direct", origin, action: "todos.create" };

describe("splitWorkbenchEvidence", () => {
  it("carries direct proof apart from browser proof", () => {
    const split = splitWorkbenchEvidence([journey, direct, { proof: "bogus", origin }]);
    expect(split.browser).toEqual([journey]);
    expect(split.direct).toEqual([direct]);
    expect(isUiJourneyEvidence(split.direct)).toBe(false);
    expect(isUiJourneyEvidence(split.browser)).toBe(true);
  });

  it("reads the engine tool's shape (actions list, screenshots) as direct proof", () => {
    const tool = { proof: "direct", origin, actions: ["todos.create"], screenshots: [] };
    expect(splitWorkbenchEvidence([tool]).direct).toEqual([
      { proof: "direct", origin, actions: ["todos.create"] },
    ]);
  });

  it("drops malformed direct items without dropping the rest", () => {
    expect(readWorkbenchDirectEvidence([direct, { proof: "direct" }, "x"])).toEqual([direct]);
    expect(readWorkbenchDirectEvidence(undefined)).toEqual([]);
  });
});

describe("workbenchFunctionalOutcome", () => {
  it("counts a passing direct call as functional evidence", () => {
    expect(workbenchFunctionalOutcome("call", { workbenchEvidence: [direct] }, false)).toBe(
      "passed",
    );
    expect(
      workbenchFunctionalOutcome("workflow", { workbenchEvidence: [direct, journey] }, false),
    ).toBe("passed");
  });

  it("counts a failed call or expectation as a failing check", () => {
    const failed = { proof: "failed", origin, error: "expect /count == 2", screenshots: [] };
    expect(workbenchFunctionalOutcome("state", { workbenchEvidence: [failed] }, false)).toBe(
      "failed",
    );
    expect(workbenchFunctionalOutcome("call", { workbenchEvidence: [direct] }, true)).toBe(
      "failed",
    );
  });

  it("ignores browser-only and non-direct actions", () => {
    expect(workbenchFunctionalOutcome("batch", { workbenchEvidence: [journey] }, false)).toBeNull();
    expect(workbenchFunctionalOutcome("call", { workbenchEvidence: [journey] }, false)).toBeNull();
    expect(workbenchFunctionalOutcome("adopt", undefined, false)).toBeNull();
    expect(workbenchFunctionalOutcome("call", undefined, true)).toBeNull();
  });

  it("keys re-runs of the same action together", () => {
    expect(workbenchCheckKey({ action: "call", name: "todos.create", input: "{}" })).toBe(
      "workbench call todos.create",
    );
    expect(workbenchCheckKey({ action: "workflow", workflow: "checkout" })).toBe(
      "workbench workflow checkout",
    );
  });
});
