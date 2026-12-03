import React from "react";
import { render } from "ink";
import { mkdtemp, rm } from "node:fs/promises";
import { PassThrough } from "node:stream";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  loadGoalRuns,
  recordGoalVerifierResult,
  upsertGoalRun,
  type GoalVerificationResult,
} from "@prestyj/engine/internal/core/goal-store.js";
import { runGoalVerifierCommand } from "@prestyj/engine/internal/core/goal-verifier.js";
import { startGoalWorker } from "@prestyj/engine/internal/core/goal-worker.js";
import { App, type AppProps } from "./App.js";
import { TerminalSizeProvider } from "./hooks/useTerminalSize.js";
import { ScreenRecorder, makeRecordingStdout } from "./testing/screen-recorder.js";
import type * as ModGoalWorker from "@prestyj/engine/internal/core/goal-worker.js";

vi.mock("@prestyj/engine/internal/core/goal-verifier.js", () => ({
  runGoalVerifierCommand: vi.fn(),
}));
vi.mock("@prestyj/engine/internal/core/goal-worker.js", async (load) => ({
  ...(await load<typeof ModGoalWorker>()),
  startGoalWorker: vi.fn(async () => {
    throw new Error("unexpected worker dispatch");
  }),
}));

describe("RF-027 Goals TUI verifier key", () => {
  let cwd: string;
  beforeEach(async () => {
    cwd = await mkdtemp(path.join(process.cwd(), ".goal-verify-action-"));
    vi.stubEnv("EZ_GOALS_BASE", path.join(cwd, "goals"));
    vi.stubEnv("HOME", cwd);
    vi.stubEnv("USERPROFILE", cwd);
    vi.clearAllMocks();
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(cwd, { recursive: true, force: true });
  });

  it.each(["pass", "fail"] as const)(
    "records %s evidence without moving the Goal or tasks",
    async (status) => {
      await upsertGoalRun(cwd, {
        title: "Verify only",
        goal: "Prove the check",
        status: "paused",
        blockers: ["User pause"],
        verifier: { description: "Configured check", command: "mock-check", machine: "mock-box" },
        tasks: [
          { id: "pending", title: "Not started", prompt: "Work", status: "pending", attempts: 0 },
          { id: "failed", title: "Failed attempt", prompt: "Work", status: "failed", attempts: 1 },
          { id: "done", title: "Already done", prompt: "Work", status: "done", attempts: 0 },
        ],
        evidence: [
          {
            id: "prior",
            kind: "summary",
            label: "Prior evidence",
            createdAt: "2024-01-01T00:00:00.000Z",
          },
        ],
      });
      const [before] = await loadGoalRuns(cwd);
      if (!before) throw new Error("missing test Goal");
      const verification: GoalVerificationResult = {
        status,
        summary: "Verifier output",
        command: "mock-check",
        outputPath: path.join(cwd, "check.log"),
        exitCode: status === "pass" ? 0 : 1,
        checkedAt: new Date().toISOString(),
      };
      let finish!: () => void;
      vi.mocked(runGoalVerifierCommand).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () =>
              resolve({
                verification,
                durationMs: 10,
                failureClass: status === "pass" ? "verifier_pass" : "verifier_failure",
              });
          }),
      );
      const stdin = Object.assign(new PassThrough(), {
        isTTY: true,
        setRawMode: () => {},
        ref: () => {},
        unref: () => {},
      }) as unknown as NodeJS.ReadStream;
      const recorder = new ScreenRecorder({ columns: 100, rows: 40 });
      const store: NonNullable<AppProps["sessionStore"]> = {
        overlay: "goal",
        messages: [{ role: "system", content: "system" }],
        history: [],
        planSteps: [],
      };
      const app = render(
        <TerminalSizeProvider>
          <App
            model="gpt-6.2-sol"
            provider="openai"
            tools={[]}
            messages={store.messages}
            maxTokens={100}
            version="test"
            cwd={cwd}
            sessionStore={store}
          />
        </TerminalSizeProvider>,
        { stdin, stdout: makeRecordingStdout(recorder), patchConsole: false },
      );
      try {
        await vi.waitFor(() => expect(recorder.fullText()).toContain(before.title));
        await vi.waitFor(() => {
          // The paused-run transcript can contain the title before the pane
          // finishes loading and the key becomes actionable.
          if (!vi.mocked(runGoalVerifierCommand).mock.calls.length) stdin.push("v");
          expect(runGoalVerifierCommand).toHaveBeenCalledExactlyOnceWith({
            cwd,
            runId: before.id,
            command: "mock-check",
            machine: "mock-box",
          });
        });
        expect((await loadGoalRuns(cwd))[0]).toEqual(before);
        stdin.push("v"); // an in-flight key repeat cannot start another check
        await new Promise<void>((resolve) => setImmediate(resolve));
        finish();
        await vi.waitFor(async () => {
          const [after] = await loadGoalRuns(cwd);
          expect(after?.verifier?.lastResult).toEqual(verification);
          expect(after).toEqual({
            ...before,
            updatedAt: after?.updatedAt,
            verifier: { ...before.verifier, lastResult: verification },
            evidence: [
              ...before.evidence,
              expect.objectContaining({
                label: "Verifier result",
                kind: "log",
                path: verification.outputPath,
                content: expect.stringContaining(`status=${status}`),
              }),
            ],
          });
        });
        expect(runGoalVerifierCommand).toHaveBeenCalledTimes(1);
        expect(startGoalWorker).not.toHaveBeenCalled();
      } finally {
        app.unmount();
      }
    },
  );

  it("does not reapply a result or replace results for a changed verifier", async () => {
    const run = await upsertGoalRun(cwd, {
      title: "Goal",
      goal: "Check",
      verifier: { description: "Check", command: "old" },
    });
    const result = { status: "pass", checkedAt: new Date().toISOString(), summary: "OK" } as const;
    const evidence = vi.fn(() => ({ kind: "log" as const, label: "Verifier result" }));
    await expect(
      recordGoalVerifierResult(cwd, run.id, { command: "old" }, result, evidence),
    ).resolves.not.toBeNull();
    await expect(
      recordGoalVerifierResult(cwd, run.id, { command: "old" }, result, evidence),
    ).resolves.toBeNull();
    await upsertGoalRun(cwd, { ...run, verifier: { description: "Check", command: "new" } });
    await expect(
      recordGoalVerifierResult(
        cwd,
        run.id,
        { command: "old" },
        { ...result, checkedAt: "2100-01-01T00:00:00.000Z" },
        evidence,
      ),
    ).resolves.toBeNull();
    expect(evidence).toHaveBeenCalledTimes(1);
    expect((await loadGoalRuns(cwd))[0]?.evidence).toHaveLength(1);
  });
});
