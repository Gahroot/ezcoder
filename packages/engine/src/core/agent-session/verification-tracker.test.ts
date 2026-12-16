import { describe, expect, it } from "vitest";
import { VerificationGate } from "../verification-gate.js";
import { VerificationTracker } from "./verification-tracker.js";

const origin = "http://127.0.0.1:3000";

function setup() {
  const gate = new VerificationGate();
  const tracker = new VerificationTracker(gate, "/tmp/ez-tracker", () => [], true);
  let n = 0;
  const run = async (
    name: string,
    args: Record<string, unknown>,
    details: unknown,
    isError = false,
  ) => {
    const toolCallId = `c${++n}`;
    await tracker.recordToolCallStart({ type: "tool_call_start", toolCallId, name, args });
    await tracker.recordToolCallEnd(
      { type: "tool_call_end", toolCallId, result: "{}", details, isError, durationMs: 1 },
      tracker.getToolCall(toolCallId),
      false,
    );
  };
  const edit = async () => {
    gate.beginRun();
    await run("edit", { file_path: "src/app.ts", old_text: "a", new_text: "b" }, { diff: "+b" });
  };
  return { gate, run, edit };
}

describe("VerificationTracker and Workbench direct proof", () => {
  it("clears owed verification with a passing direct call", async () => {
    const { gate, run, edit } = setup();
    await edit();
    expect(gate.isOwed()).toBe(true);
    await run(
      "workbench",
      { action: "call", name: "todos.create" },
      { workbenchEvidence: [{ proof: "direct", origin }] },
    );
    expect(gate.isOwed()).toBe(false);
    expect(gate.evidence("run")).toEqual([
      expect.objectContaining({ command: "workbench call todos.create", status: "passed" }),
    ]);
  });

  it("records a failed expectation as a failing check until the same call passes", async () => {
    const { gate, run, edit } = setup();
    await edit();
    const args = { action: "call", name: "todos.create" };
    await run(
      "workbench",
      args,
      { workbenchEvidence: [{ proof: "failed", origin, error: "expect failed", screenshots: [] }] },
      true,
    );
    expect(gate.verificationProblem()).toContain("a check failed");
    await run("workbench", args, { workbenchEvidence: [{ proof: "direct", origin }] });
    expect(gate.isOwed()).toBe(false);
  });

  it("never counts a browser batch or discovery as a functional check", async () => {
    const { gate, run, edit } = setup();
    await edit();
    await run(
      "workbench",
      { action: "batch", url: origin, batch: "{}" },
      { workbenchEvidence: [{ proof: "ui-journey", origin, screenshots: [] }] },
    );
    await run("workbench", { action: "discover" }, undefined);
    expect(gate.isOwed()).toBe(true);
  });
});
