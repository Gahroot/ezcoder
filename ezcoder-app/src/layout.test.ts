// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/event", () => ({
  emit: vi.fn(async () => {}),
  listen: vi.fn(async () => () => {}),
}));

import { emit } from "@tauri-apps/api/event";
import {
  bootLayout,
  installLayoutReload,
  LAYOUT_EVENT,
  LAYOUT_KEY,
  prepareStudioBoot,
  readLayout,
  setLayout,
} from "./layout";

afterEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  document.documentElement.removeAttribute("data-booting");
  document.documentElement.classList.remove("layout-studio");
  document.getElementById("boot")?.remove();
});

describe("layout switch", () => {
  it("defaults to Classic, with nothing saved or anything unknown saved", () => {
    expect(readLayout()).toBe("classic");
    localStorage.setItem(LAYOUT_KEY, "sidebar");
    expect(readLayout()).toBe("classic");
    expect(readLayout(null)).toBe("classic");
  });

  it("keeps a saved Studio choice", () => {
    localStorage.setItem(LAYOUT_KEY, "studio");
    expect(readLayout()).toBe("studio");
    expect(bootLayout("")).toBe("studio");
  });

  it("always boots the What's new window in Classic", () => {
    localStorage.setItem(LAYOUT_KEY, "studio");
    expect(bootLayout("?whatsnew=1&mode=calm")).toBe("classic");
  });

  it("saves the choice, tells every window, and reloads this one", async () => {
    const reload = vi.fn();
    await setLayout("studio", { reload });
    expect(localStorage.getItem(LAYOUT_KEY)).toBe("studio");
    expect(emit).toHaveBeenCalledWith(LAYOUT_EVENT, "studio");
    expect(reload).toHaveBeenCalledOnce();
  });

  it("reloads another window only when the layout really changed", () => {
    const reload = vi.fn();
    const stop = installLayoutReload("classic", reload);
    const fire = (newValue: string) =>
      window.dispatchEvent(new StorageEvent("storage", { key: LAYOUT_KEY, newValue }));
    fire("classic");
    expect(reload).not.toHaveBeenCalled();
    fire("studio");
    expect(reload).toHaveBeenCalledOnce();
    stop();
  });

  it("gives Studio its launch splash host before its entry runs", () => {
    prepareStudioBoot();
    expect(document.documentElement.hasAttribute("data-booting")).toBe(true);
    expect(document.getElementById("boot")?.hasAttribute("data-tauri-drag-region")).toBe(true);
  });
});
