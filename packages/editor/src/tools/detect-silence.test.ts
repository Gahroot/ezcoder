import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { framesToTimecode } from "../core/format.js";
import { probeMedia, runFfmpeg } from "../core/media/ffmpeg.js";
import { createDetectSilenceTool } from "./detect-silence.js";
import { createWriteEdlTool } from "./write-edl.js";
import type * as ModNodeOs from "node:os";

vi.mock("node:os", async (importOriginal) => ({
  ...(await importOriginal<typeof ModNodeOs>()),
  tmpdir: vi.fn(),
}));
vi.mock("../core/media/ffmpeg.js", () => ({
  checkFfmpeg: () => true,
  probeMedia: vi.fn(),
  runFfmpeg: vi.fn(),
}));

const ctx = { toolCallId: "silence-test", signal: new AbortController().signal };
const fps = 25;
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(process.cwd(), ".silence-test-"));
  vi.mocked(tmpdir).mockReturnValue(dir);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function mockSilences(durationSec: number, silences: [number, number][]) {
  vi.mocked(probeMedia).mockReturnValue({ durationSec, frameRate: fps });
  vi.mocked(runFfmpeg).mockResolvedValue({
    code: 0,
    stdout: "",
    stderr: silences
      .map(([start, end]) => `silence_start: ${start}\nsilence_end: ${end}`)
      .join("\n"),
  });
}

describe("detect_silence → write_edl", () => {
  it("keeps the preview bounded and writes all 41 frame-aligned keep segments contiguously", async () => {
    mockSilences(
      163,
      Array.from({ length: 40 }, (_, i) => [4 * i + 2.23, 4 * i + 3.17]),
    );
    const detector = createDetectSilenceTool(dir);
    const detected = JSON.parse(
      String(await detector.execute({ input: "podcast.mp4", paddingSec: 0 }, ctx)),
    );
    expect(detected).toMatchObject({ fps, keeps: 41, silences: 40, omitted: 11 });
    expect(detected.head).toHaveLength(15);
    expect(detected.tail).toHaveLength(15);
    expect(detected).not.toHaveProperty("events");
    expect(detected.keepRangesPath).toEqual(expect.any(String));

    const writer = createWriteEdlTool(dir);
    const params = writer.parameters.parse({
      output: "clean.edl",
      title: "All silence cuts",
      frameRate: detected.fps,
      keepRanges: {
        path: detected.keepRangesPath,
        reel: "PODCAST",
        track: "B",
        clipName: "podcast.mp4",
      },
    });
    const written = JSON.parse(String(await writer.execute(params, ctx)));
    const edl = readFileSync(written.path, "utf8");
    const eventLines = edl.split("\n").filter((line) => /^\d+ {2}/.test(line));
    expect(eventLines).toHaveLength(41);
    const timecode = (frames: number) => framesToTimecode(frames, fps);
    let record = 0;
    for (const [i, line] of eventLines.entries()) {
      const sourceIn = i === 0 ? 0 : 100 * (i - 1) + 80;
      const sourceOut = i === 40 ? 4_075 : 100 * i + 55;
      const recordOut = record + sourceOut - sourceIn;
      expect(line.trim().split(/\s+/)).toEqual([
        String(i + 1).padStart(3, "0"),
        "PODCAST",
        "B",
        "C",
        timecode(sourceIn),
        timecode(sourceOut),
        timecode(record),
        timecode(recordOut),
      ]);
      record = recordOut;
    }
    expect(written).toMatchObject({ events: 41, recordFrames: record });
    expect(edl.match(/^\* FROM CLIP NAME: podcast\.mp4$/gm)).toHaveLength(41);
    await expect(writer.execute({ ...params, frameRate: 30 }, ctx)).resolves.toMatch(
      /^error:.*25 fps/,
    );
  });

  it("requires an unambiguous event source and reports an unreadable handoff", async () => {
    const writer = createWriteEdlTool(dir);
    const base = { title: "Silence cuts", output: "clean.edl", frameRate: fps };
    const keepRanges = { path: "missing.json", reel: "PODCAST" };
    const events = [{ reel: "PODCAST", sourceInFrame: 0, sourceOutFrame: 25 }];
    const write = (params: unknown) => writer.execute(writer.parameters.parse(params), ctx);
    await expect(write(base)).resolves.toMatch(/^error:.*exactly one event source/);
    await expect(write({ ...base, events, keepRanges })).resolves.toMatch(
      /^error:.*exactly one event source/,
    );
    await expect(write({ ...base, keepRanges })).resolves.toMatch(
      /^error:.*cannot load keep ranges.*keepRangesPath/,
    );
  });

  it("keeps small lists inline without pairing later frame bounds to a sub-frame keep", async () => {
    mockSilences(4, [[0.01, 1]]);
    const detector = createDetectSilenceTool(dir);
    const detected = JSON.parse(
      String(await detector.execute({ input: "short.mp4", paddingSec: 0 }, ctx)),
    );
    expect(detected.events).toEqual([{ startSec: 1, endSec: 4, startFrame: 25, endFrame: 100 }]);
    expect(detected).not.toHaveProperty("keepRangesPath");

    const writer = createWriteEdlTool(dir);
    const params = writer.parameters.parse({
      output: "short.edl",
      title: "Short",
      frameRate: fps,
      events: [{ reel: "SHORT", sourceInFrame: 25, sourceOutFrame: 100 }],
    });
    expect(JSON.parse(String(await writer.execute(params, ctx)))).toMatchObject({
      events: 1,
      recordFrames: 75,
    });
  });
});
