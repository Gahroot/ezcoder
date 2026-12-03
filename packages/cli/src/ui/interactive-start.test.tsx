import React from "react";
import type * as AgentLoopModule from "./hooks/useAgentLoop.js";
import { render } from "ink";
import { mkdtemp, rm } from "node:fs/promises";
import { PassThrough } from "node:stream";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App, type AppProps } from "./App.js";
import { SessionManager } from "@prestyj/engine/internal/core/session-manager.js";
import { ScreenRecorder, makeRecordingStdout } from "./testing/screen-recorder.js";
import { TerminalSizeProvider } from "./hooks/useTerminalSize.js";
import { createTerminalHistoryPrinter } from "./terminal-history.js";

const run = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("./hooks/useAgentLoop.js", async (load) => {
  const actual = await load<typeof AgentLoopModule>();
  return {
    ...actual,
    useAgentLoop: (...args: Parameters<typeof actual.useAgentLoop>) => ({
      ...actual.useAgentLoop(...args),
      run,
    }),
  };
});

describe("interactive submission", () => {
  let cwd: string;
  beforeEach(async () => {
    cwd = await mkdtemp(path.join(process.cwd(), ".interactive-start-"));
    vi.stubEnv("HOME", cwd);
    vi.stubEnv("USERPROFILE", cwd);
    run.mockClear();
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    // Windows can hold the folder briefly after the app unmounts; retry the delete.
    await rm(cwd, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  function mount(store: NonNullable<AppProps["sessionStore"]>, extra: Partial<AppProps> = {}) {
    const stdin = Object.assign(new PassThrough(), {
      isTTY: true,
      setRawMode: () => {},
      ref: () => {},
      unref: () => {},
    }) as unknown as NodeJS.ReadStream;
    const recorder = new ScreenRecorder({ columns: 100, rows: 40 });
    const mounted = render(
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
          terminalHistoryPrinter={createTerminalHistoryPrinter()}
          {...extra}
        />
      </TerminalSizeProvider>,
      {
        stdin,
        stdout: makeRecordingStdout(recorder),
        patchConsole: false,
      },
    );
    return {
      unmount() {
        mounted.unmount();
        expect(recorder.fullText()).not.toMatch(/ERROR|TypeError/);
      },
    };
  }
  function session(initialPrompt: string): NonNullable<AppProps["sessionStore"]> {
    return {
      initialPrompt,
      messages: [{ role: "system", content: "system" }],
      history: [],
      planSteps: [],
    };
  }
  it("prints the positional prompt as one user row and never resubmits after a remount", async () => {
    const store = session("explain this project");
    const output = vi.fn();
    const app = mount(store, { enqueueHistoryWrite: output });
    try {
      await vi.waitFor(() => expect(run).toHaveBeenCalledWith("explain this project"));
      expect(store.history.filter((item) => item.kind === "user")).toMatchObject([
        { text: "explain this project" },
      ]);
      expect(output.mock.calls.flat().join("")).toContain("explain this project");
    } finally {
      app.unmount();
    }
    const next = mount(store);
    try {
      expect(run).toHaveBeenCalledTimes(1);
    } finally {
      next.unmount();
    }
  });
  it("routes /new locally and rotates to a separately resumable session", async () => {
    const sessionsDir = path.join(cwd, "sessions");
    const sm = new SessionManager(sessionsDir);
    const old = await sm.create(cwd, "openai", "gpt-6.2-sol");
    const store = { ...session("/new"), sessionId: old.id, sessionPath: old.path };
    const resetUI = vi.fn<NonNullable<AppProps["resetUI"]>>();
    const app = mount(store, { sessionsDir, resetUI });
    try {
      await vi.waitFor(() => expect(resetUI).toHaveBeenCalledTimes(1));
      const next = resetUI.mock.calls[0]![0]!;
      expect(next).toMatchObject({ wipeSession: true, messages: [{ role: "system" }] });
      expect(store.sessionId).not.toBe(old.id);
      expect(next.sessionPath).not.toBe(old.path);
      expect(await sm.findAnyById(store.sessionId, cwd)).toBe(next.sessionPath);
      expect(await sm.findAnyById(old.id, cwd)).toBe(old.path);
      expect(run).not.toHaveBeenCalled();
    } finally {
      app.unmount();
    }
  });
});
