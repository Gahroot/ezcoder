// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const loaded: string[] = [];
vi.mock("@tauri-apps/api/event", () => ({
  emit: vi.fn(async () => {}),
  listen: vi.fn(async () => () => {}),
}));

async function boot(search = ""): Promise<void> {
  window.history.replaceState(null, "", `/${search}`);
  await import("./main");
  await vi.waitFor(() => expect(loaded.length).toBe(1));
}

beforeEach(() => {
  vi.resetModules();
  loaded.length = 0;
  // Fresh factories each time: a module factory runs once per module registry.
  vi.doMock("./classic-main", () => {
    loaded.push("classic");
    return {};
  });
  vi.doMock("./studio/main", () => {
    loaded.push("studio");
    return {};
  });
});
afterEach(() => {
  localStorage.clear();
  document.getElementById("boot")?.remove();
  document.documentElement.removeAttribute("data-booting");
});

describe("boot switch", () => {
  it("loads only the Classic UI by default", async () => {
    await boot();
    expect(loaded).toEqual(["classic"]);
    expect(document.getElementById("boot")).toBeNull();
  });

  it("loads only the Studio UI when Studio was chosen", async () => {
    localStorage.setItem("ez.layout", "studio");
    await boot();
    expect(loaded).toEqual(["studio"]);
    expect(document.getElementById("boot")).not.toBeNull();
  });

  it("keeps the What's new window on Classic", async () => {
    localStorage.setItem("ez.layout", "studio");
    await boot("?whatsnew=1");
    expect(loaded).toEqual(["classic"]);
  });
});
