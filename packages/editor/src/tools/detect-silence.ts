import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve as resolvePath } from "node:path";
import { z } from "zod";
import type { AgentTool } from "@prestyj/agent";
import { compact, err, summarizeList } from "../core/format.js";
import { checkFfmpeg, probeMedia, runFfmpeg } from "../core/media/ffmpeg.js";
import { alignSilenceRange, keepRangesFromSilences, parseSilenceDetect } from "../core/silence.js";

const DetectSilenceParams = z.object({
  input: z.string().describe("Media file (video or audio). ffmpeg reads the audio stream."),
  noiseDb: z
    .number()
    .optional()
    .describe("Threshold in dB below which is silent (default -30, more negative = stricter)."),
  minDurationSec: z
    .number()
    .positive()
    .optional()
    .describe("Minimum silence length to report (default 0.5s)."),
  paddingSec: z
    .number()
    .min(0)
    .optional()
    .describe("Padding around keep-ranges so cuts don't slice syllables (default 0.1s)."),
  returnKeeps: z
    .boolean()
    .optional()
    .describe(
      "If true (default), return frame-aligned KEEP ranges for write_edl (inline or by path). " +
        "If false, return raw silence ranges only.",
    ),
  frameRate: z
    .number()
    .positive()
    .optional()
    .describe("Used to add frame-aligned ranges. Auto-detected from probe if omitted."),
});

export function createDetectSilenceTool(cwd: string): AgentTool<typeof DetectSilenceParams> {
  return {
    name: "detect_silence",
    description:
      "Find silent regions in an audio/video file via ffmpeg silencedetect. " +
      "Default returns frame-aligned KEEP ranges (the parts to keep, with optional padding). " +
      "For long lists, head/tail are previews only: pass keepRangesPath to write_edl as " +
      "keepRanges.path to use every range. For inline events, map startFrame/endFrame to " +
      "sourceInFrame/sourceOutFrame and supply reel/track. Then call import_edl.",
    parameters: DetectSilenceParams,
    async execute(
      {
        input,
        noiseDb = -30,
        minDurationSec = 0.5,
        paddingSec = 0.1,
        returnKeeps = true,
        frameRate,
      },
      ctx,
    ) {
      if (!checkFfmpeg()) return err("ffmpeg not on PATH", "install ffmpeg");
      const abs = resolvePath(cwd, input);

      // Probe for fps + duration. fps is needed for frame alignment; duration
      // closes any unterminated trailing silence the filter omits.
      const probe = probeMedia(abs);
      if (!probe) return err(`probe failed for ${abs}`, "verify file exists and is media");
      const fps = frameRate ?? probe.frameRate ?? 30;
      const totalSec = probe.durationSec;

      // Run silencedetect. "-f null -" discards output; the filter writes to stderr.
      const r = await runFfmpeg(
        [
          "-i",
          abs,
          "-af",
          `silencedetect=noise=${noiseDb}dB:d=${minDurationSec}`,
          "-f",
          "null",
          "-",
        ],
        { signal: ctx.signal },
      );
      if (r.code !== 0) {
        return err(`ffmpeg exited ${r.code}`, "check input file is valid media");
      }

      const silences = parseSilenceDetect(r.stderr, totalSec);

      if (!returnKeeps) {
        const summary = summarizeList(silences, 30);
        return compact({
          ranges: silences,
          totalSec,
          fps,
          count: summary.total,
          omitted: summary.omitted,
          ...(summary.omitted > 0 ? { head: summary.head, tail: summary.tail } : {}),
        });
      }

      const keeps = keepRangesFromSilences(silences, totalSec, paddingSec);
      const events = keeps.flatMap((keep) => {
        const frames = alignSilenceRange(keep, fps);
        return frames ? [{ startSec: keep.startSec, endSec: keep.endSec, ...frames }] : [];
      });
      const summary = summarizeList(events, 30);
      const stats = {
        totalSec,
        fps,
        silences: silences.length,
        keeps: summary.total,
        omitted: summary.omitted,
      };
      if (summary.omitted === 0) return compact({ ...stats, events });

      try {
        const keepRangesPath = join(mkdtempSync(join(tmpdir(), "ezeditor-silence-")), "keeps.json");
        writeFileSync(keepRangesPath, JSON.stringify({ fps, events }), "utf8");
        return compact({ ...stats, keepRangesPath, head: summary.head, tail: summary.tail });
      } catch (e) {
        return err(
          `cannot save full keep ranges: ${(e as Error).message}`,
          "check temp directory permissions and free space",
        );
      }
    },
  };
}
