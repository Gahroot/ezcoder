import { spawnSync } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import { detectHost } from "./detect.js";

vi.mock("node:os", () => ({ platform: () => "win32" }));
vi.mock("node:child_process", () => ({ spawnSync: vi.fn() }));

describe("Windows tasklist detection", () => {
  it.each([
    [["Adobe Premiere Pro.exe", "RESOLVE.EXE"], "resolve"],
    [["ResolveHelper.exe", "Adobe Premiere Pro.exe"], "premiere"],
    [["NotResolve.exe", "Resolve.exe.bak"], "none"],
  ] as const)("classifies %j as %s", (images, expected) => {
    vi.mocked(spawnSync).mockReturnValue({
      stdout: images.map((name) => `"${name}","123","Console","1","1,234 K"`).join("\r\n"),
      status: 0,
      signal: null,
      output: [],
      stderr: "",
      pid: 1,
    });
    expect(detectHost().name).toBe(expected);
    expect(spawnSync).toHaveBeenCalledWith("tasklist", ["/FO", "CSV", "/NH"], { encoding: "utf8" });
  });
});
