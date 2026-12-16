import { readFileSync, rmSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { routeEditorVideos } from "./video-attachments.js";

vi.mock("node:os", () => ({ tmpdir: () => import.meta.dirname }));
const video = {
  kind: "video",
  fileName: "my cut.mov",
  filePath: String.raw`C:\Media Files\my cut.mov`,
  data: "",
};

describe("editor video routing", () => {
  it("keeps the command and filenames visible but sends expansion and exact paths to tools", () => {
    const second = { ...video, fileName: "two.mp4", filePath: "/mnt/media/two.mp4" };
    const { displayText, agentText } = routeEditorVideos("/youtube", "expanded instructions", [
      video,
      second,
    ]);
    expect(displayText).toBe("/youtube [Video: my cut.mov] [Video: two.mp4]");
    for (const part of ["expanded instructions", video.filePath, second.filePath])
      expect(agentText).toContain(part);
  });
  it("keeps plain text unchanged", () => {
    expect(routeEditorVideos("hello", "hello", [])).toEqual({
      displayText: "hello",
      agentText: "hello",
    });
  });
  it("persists pathless video on attachment-only submit", () => {
    const { agentText } = routeEditorVideos("", "", [{ ...video, filePath: "", data: "YWJj" }]);
    const file = agentText.slice(agentText.indexOf(": ") + 2);
    try {
      expect(readFileSync(file, "utf8")).toBe("abc");
    } finally {
      rmSync(file, { force: true });
    }
  });
  it("reports an unusable attachment rather than inventing a path", () => {
    expect(routeEditorVideos("", "", [{ ...video, filePath: "" }]).agentText).toContain(
      "unavailable: my cut.mov",
    );
  });
});
