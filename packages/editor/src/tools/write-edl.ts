import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve as resolvePath } from "node:path";
import { z } from "zod";
import type { AgentTool } from "@prestyj/agent";
import { buildEdl, totalRecordFrames } from "../core/edl.js";
import { compact, err } from "../core/format.js";
import { safeOutputPath } from "../core/safe-paths.js";

const ClipSchema = z.object({
  reel: z
    .string()
    .describe("Source clip identifier (≤8 chars best). NLEs match this to a media pool item."),
  track: z.enum(["V", "A", "B", "A1", "A2"]).default("V"),
  clipName: z
    .string()
    .optional()
    .describe("Optional human label for the * FROM CLIP NAME comment."),
});

const EventSchema = ClipSchema.extend({
  sourceInFrame: z.number().int().min(0),
  sourceOutFrame: z.number().int().min(1),
});

const KeepRangesFileSchema = z.object({
  fps: z.number().positive(),
  events: z
    .array(
      z.object({
        startFrame: z.number().int().min(0),
        endFrame: z.number().int().min(1),
      }),
    )
    .min(1),
});

const WriteEdlParams = z.object({
  output: z.string().describe("Output .edl path (relative paths resolve to cwd)."),
  title: z.string(),
  frameRate: z
    .number()
    .positive()
    .describe("Frames per second; match detect_silence's fps when using keepRanges."),
  events: z
    .array(EventSchema)
    .min(1)
    .optional()
    .describe(
      "Ordered list of kept segments, laid out contiguously on the record timeline. " +
        "Supply events or keepRanges, not both.",
    ),
  keepRanges: ClipSchema.extend({
    path: z.string().describe("The keepRangesPath from detect_silence."),
  })
    .optional()
    .describe(
      "Use all ranges from detect_silence for one source clip. Provide its reel, track, " +
        "and optional clipName here, and omit events; do not use the head/tail preview.",
    ),
  dropFrame: z.boolean().optional(),
});

export function createWriteEdlTool(cwd: string): AgentTool<typeof WriteEdlParams> {
  return {
    name: "write_edl",
    description:
      "Write a CMX 3600 EDL file from a decision list. Events are placed contiguously " +
      "on the record timeline in the order given. Use this to BUILD a rebuilt timeline " +
      "(silence cut, take selection, reordering) then call import_edl to load it into " +
      "the host. This is the canonical workaround for Resolve's missing razor.\n\n" +
      "For long silence cuts pass detect_silence's keepRangesPath as keepRanges.path rather than " +
      "manually copying its preview. Output is one-line confirmation only (LLM-optimized).",
    parameters: WriteEdlParams,
    async execute({ output, title, frameRate, events, keepRanges, dropFrame }) {
      const invalidSource = () =>
        err(
          "provide exactly one event source",
          "pass events or detect_silence's keepRangesPath as keepRanges.path",
        );
      if (keepRanges) {
        if (events) return invalidSource();
        const { path, ...clip } = keepRanges;
        try {
          const saved = KeepRangesFileSchema.parse(
            JSON.parse(readFileSync(resolvePath(cwd, path), "utf8")),
          );
          if (saved.fps !== frameRate) {
            return err(
              `keep ranges were aligned at ${saved.fps} fps, not ${frameRate}`,
              "use the fps returned by detect_silence",
            );
          }
          events = saved.events.map(({ startFrame, endFrame }) => ({
            ...clip,
            sourceInFrame: startFrame,
            sourceOutFrame: endFrame,
          }));
        } catch (e) {
          return err(
            `cannot load keep ranges: ${(e as Error).message}`,
            "use keepRangesPath from detect_silence",
          );
        }
      } else if (!events) {
        return invalidSource();
      }
      try {
        const text = buildEdl({ title, frameRate, events, dropFrame });
        const abs = safeOutputPath(cwd, output);
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, text, "utf8");
        const totalFrames = totalRecordFrames(events);
        return compact({
          ok: true,
          path: abs,
          events: events.length,
          recordFrames: totalFrames,
          recordSec: +(totalFrames / frameRate).toFixed(2),
        });
      } catch (e) {
        return err(
          (e as Error).message,
          "verify event sourceOutFrame > sourceInFrame and frameRate > 0",
        );
      }
    },
  };
}
