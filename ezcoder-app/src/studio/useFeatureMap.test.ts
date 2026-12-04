// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FeatureMapAction, FeatureMapFeature } from "./agent";

const agent = vi.hoisted(() => ({
  fixFeatureMapAction: vi.fn(),
  markFeatureMapAction: vi.fn(),
}));
const toast = vi.hoisted(() => vi.fn());

vi.mock("./agent", () => ({
  getFeatureMap: vi.fn(() => new Promise(() => {})),
  fixFeatureMapAction: agent.fixFeatureMapAction,
  markFeatureMapAction: agent.markFeatureMapAction,
  subscribe: () => () => {},
}));
vi.mock("./toast", () => ({ toast }));

import { useFeatureMap } from "./useFeatureMap";

beforeEach(() => {
  agent.fixFeatureMapAction.mockReset();
  agent.markFeatureMapAction.mockReset();
  toast.mockReset();
});

describe("useFeatureMap", () => {
  // Regression: two windows on one project showed different panels until one switched project.
  it("follows another window opening or closing the same project's map", () => {
    localStorage.clear();
    const { result } = renderHook(() =>
      useFeatureMap({ enabled: true, cwd: "/work/shop", running: false, onSend: () => true }),
    );
    const store = (key: string, newValue: string) =>
      act(() => {
        window.dispatchEvent(new StorageEvent("storage", { key, newValue }));
      });
    store("ez-feature-map-open:/work/shop", "1");
    expect(result.current.open).toBe(true);
    store("ez-feature-map-open:/work/shop", "0");
    expect(result.current.open).toBe(false);
  });
});

describe("useFeatureMap fixes", () => {
  const action = {
    id: "split:a.ts",
    kind: "split",
    subject: "a.ts",
    ask: "Split a.ts into smaller files",
  } as unknown as FeatureMapAction;
  const feature = {
    id: "core",
    name: "Core",
    explain: "Explain core",
    actions: [action],
  } as unknown as FeatureMapFeature;
  const setup = () => {
    const onSend = vi.fn(() => true);
    const { result } = renderHook(() =>
      useFeatureMap({ enabled: true, cwd: "/work/shop", running: false, onSend }),
    );
    return { result, onSend };
  };

  it("leaves a fix to a free fleet node and says where it runs", async () => {
    agent.fixFeatureMapAction.mockResolvedValue({
      ran: "fleet",
      node: "groot-pc",
      agentId: "agent-1",
    });
    const { result, onSend } = setup();
    let ok = false;
    await act(async () => {
      ok = result.current.run(feature, action);
    });
    expect(ok).toBe(true);
    expect(agent.fixFeatureMapAction).toHaveBeenCalledWith("core", "split:a.ts");
    expect(toast).toHaveBeenCalledWith("Fixing on groot-pc. You'll see it in background agents.");
    expect(onSend).not.toHaveBeenCalled();
    expect(agent.markFeatureMapAction).not.toHaveBeenCalled();
  });

  it("sends the fix to the window's agent when no node takes it", async () => {
    agent.fixFeatureMapAction.mockResolvedValue({ ran: "local" });
    const { result, onSend } = setup();
    await act(async () => {
      result.current.run(feature, action);
    });
    expect(onSend).toHaveBeenCalledWith(
      "Split a.ts into smaller files",
      expect.stringContaining("a.ts"),
    );
    expect(agent.markFeatureMapAction).toHaveBeenCalledWith("core", "split:a.ts");
    expect(result.current.working.has("core")).toBe(true);
    expect(toast).not.toHaveBeenCalled();
  });

  it("keeps explain in the chat", () => {
    const { result, onSend } = setup();
    expect(result.current.run(feature, "explain")).toBe(true);
    expect(onSend).toHaveBeenCalledWith("Explain core", "Explain how Core works");
    expect(agent.fixFeatureMapAction).not.toHaveBeenCalled();
  });
});
