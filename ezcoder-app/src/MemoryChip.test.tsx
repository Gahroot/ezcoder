// @vitest-environment jsdom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { getResources, type ResourcesSnapshot } from "./agent";
import { MemoryChip, RESOURCES_POLL_MS, formatMemory } from "./MemoryChip";

vi.mock("./agent", () => ({ getResources: vi.fn() }));
const resourcesMock = vi.mocked(getResources);

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  resourcesMock.mockReset();
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
});

const SNAPSHOT: ResourcesSnapshot = {
  available: true,
  machine: { totalGb: 32, availableGb: 10, availablePercent: 31.3, low: false },
  daemon: { pid: 1, memoryGb: 0.4 },
  currentSessionId: "b",
  sessions: [
    {
      id: "a",
      project: "heavy-app",
      cwd: "/u/heavy-app",
      memoryGb: 6.2,
      processCount: 9,
      current: false,
      top: [
        { name: "node", memoryGb: 3.1 },
        { name: "chrome-headless-shell", memoryGb: 1.5 },
        { name: "esbuild", memoryGb: 0.25 },
      ],
    },
    {
      id: "b",
      project: "ezcoder",
      cwd: "/u/ezcoder",
      memoryGb: 1.4,
      processCount: 2,
      current: true,
      top: [{ name: "vitest", memoryGb: 1.4 }],
    },
    {
      id: "c",
      project: "idle",
      cwd: "/u/idle",
      memoryGb: 0,
      processCount: 0,
      current: false,
      top: [],
    },
  ],
};

describe("formatMemory", () => {
  it("shows MB under a gigabyte and one decimal above", () => {
    expect(formatMemory(0.25)).toBe("256 MB");
    expect(formatMemory(1.44)).toBe("1.4 GB");
    expect(formatMemory(12)).toBe("12.0 GB");
  });
});

describe("MemoryChip", () => {
  it("shows this window's session memory", () => {
    render(<MemoryChip snapshot={SNAPSHOT} />);
    const chip = screen.getByRole("button");
    expect(chip.textContent).toBe("1.4 GB");
    expect(chip.className).not.toContain("is-low");
  });

  it("lists every session heaviest first with top processes and free memory", () => {
    render(<MemoryChip snapshot={SNAPSHOT} />);
    fireEvent.click(screen.getByRole("button"));
    const dialog = screen.getByRole("dialog", { name: "Memory" });
    expect(dialog.textContent).toContain("10.0 GB free of 32.0 GB");
    const rows = dialog.querySelectorAll("li");
    expect([...rows].map((r) => r.querySelector(".pop-item-main")?.textContent)).toEqual([
      "heavy-app",
      "ezcoder (this window)",
      "idle",
    ]);
    expect(rows[0]?.textContent).toContain("node 3.1 GB \u00b7 chrome-headless-shell 1.5 GB");
    expect(rows[0]?.textContent).toContain("6.2 GB");
    expect(rows[2]?.textContent).toContain("No commands running");
    expect(dialog.textContent).toContain("EZ Coder itself: 410 MB");
  });

  it("highlights a machine low on memory", () => {
    render(
      <MemoryChip
        snapshot={{ ...SNAPSHOT, machine: { ...SNAPSHOT.machine, availableGb: 2, low: true } }}
      />,
    );
    const chip = screen.getByRole("button");
    expect(chip.className).toContain("is-low");
    expect(chip.getAttribute("title")).toContain("Memory is low");
  });

  it("is hidden when memory can't be read or before the first read", () => {
    const { rerender } = render(<MemoryChip snapshot={null} />);
    expect(screen.queryByRole("button")).toBeNull();
    rerender(
      <MemoryChip
        snapshot={{
          ...SNAPSHOT,
          available: false,
          sessions: SNAPSHOT.sessions.map((s) => ({ ...s, memoryGb: null, top: [] })),
        }}
      />,
    );
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("polls only while the window is visible", async () => {
    vi.useFakeTimers();
    resourcesMock.mockResolvedValue(SNAPSHOT);
    render(<MemoryChip />);
    await act(async () => {});
    expect(resourcesMock).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button").textContent).toBe("1.4 GB");

    await act(async () => vi.advanceTimersByTime(RESOURCES_POLL_MS));
    expect(resourcesMock).toHaveBeenCalledTimes(2);

    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    await act(async () => vi.advanceTimersByTime(RESOURCES_POLL_MS * 3));
    expect(resourcesMock).toHaveBeenCalledTimes(2);

    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(resourcesMock).toHaveBeenCalledTimes(3);
  });
});
