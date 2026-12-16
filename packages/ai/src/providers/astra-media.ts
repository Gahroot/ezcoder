import { execFile } from "node:child_process";
import { z } from "zod";
import { EZCoderAIError, ProviderError } from "../errors.js";
import type {
  ContentPart,
  StreamEvent,
  StreamOptions,
  StreamResponse,
  VideoContent,
} from "../types.js";

type Item = Record<string, unknown>;
type Round = AsyncGenerator<StreamEvent, StreamResponse>;
const maxBytes = 20 * 1024 * 1024;
const maxFrames = 64;
const maxSeconds = 120;
const maxCalls = 16;
const budgetNote =
  "Video sampling is complete for this turn. Use the available results and identify any gaps in coverage.";
const dimensions = z.object({
  width: z.int().positive().max(8192),
  height: z.int().positive().max(8192),
});
const segment = z.object({
  start_seconds: z.number().nonnegative().default(0),
  end_seconds: z.number().positive().optional(),
  modalities: z
    .array(z.enum(["frames", "audio"]))
    .min(1)
    .max(2)
    .default(["frames"]),
  frames: z
    .object({
      fps: z.number().min(0.01).max(60),
      crop: dimensions.extend({ x: z.int().nonnegative(), y: z.int().nonnegative() }).nullish(),
      size: dimensions.nullish(),
    })
    .nullish(),
});

function capability(message: string) {
  return new EZCoderAIError(message, { source: "capability" });
}

// Only the authorized bytes on stdin are seekable (including MP4s with a trailing moov atom).
function decode(
  binary: "ffmpeg" | "ffprobe",
  bytes: Buffer,
  args: string[],
  signal?: AbortSignal,
  start = 0,
) {
  signal?.throwIfAborted();
  return new Promise<Buffer>((resolve, reject) => {
    const child = execFile(
      binary,
      [
        "-loglevel",
        "fatal",
        "-max_alloc",
        "134217728",
        "-threads",
        "2",
        "-protocol_whitelist",
        "cache,pipe",
        "-format_whitelist",
        "mov,matroska,webm,avi",
        "-read_ahead_limit",
        "-1",
        ...(start ? ["-ss", String(start)] : []),
        "-i",
        "cache:pipe:0",
        ...args,
      ],
      {
        encoding: "buffer",
        maxBuffer: binary === "ffprobe" ? 65536 : maxBytes,
        timeout: 15000,
        killSignal: "SIGKILL",
        windowsHide: true,
        signal,
      },
      (err, stdout) => {
        if (signal?.aborted) return reject(signal.reason);
        if (!err) return resolve(stdout);
        reject(
          capability(
            err.code === "ENOENT"
              ? `Video analysis needs ${binary}. Install FFmpeg and ffprobe and retry.`
              : "Video decoding failed or exceeded the local limit. Try a shorter MP4.",
          ),
        );
      },
    );
    // A probe can finish before the stdin write completes.
    child.stdin?.on("error", () => {}).end(bytes);
  });
}

type Track = {
  codec_type: string;
  width: number;
  height: number;
  avg_frame_rate: string;
  duration?: string;
  side_data_list?: { rotation?: number }[];
};
async function probe(bytes: Buffer, signal?: AbortSignal) {
  const json = await decode(
    "ffprobe",
    bytes,
    [
      "-show_entries",
      "stream=codec_type,width,height,avg_frame_rate,duration:stream_side_data=rotation:format=duration",
      "-of",
      "json",
    ],
    signal,
  );
  const { streams, format } = JSON.parse(json.toString()) as {
    streams: Track[];
    format: { duration: string };
  };
  const video = streams.find((s) => s.codec_type === "video");
  // AAC padding can extend the container past the last available frame.
  const duration_seconds = Number(video?.duration ?? format?.duration);
  if (
    !video ||
    !dimensions.safeParse(video).success ||
    !(duration_seconds > 0 && Number.isFinite(duration_seconds))
  )
    throw capability("Can't determine the video dimensions or duration. Try an MP4.");
  const [n, d] = video.avg_frame_rate.split("/").map(Number);
  const source_fps = n / d;
  if (!Number.isFinite(source_fps) || source_fps <= 0)
    throw capability("Can't determine the video frame rate.");
  const rotated = video.side_data_list?.some((s) => Math.abs(s.rotation ?? 0) % 180 === 90);
  return {
    duration_seconds,
    width: rotated ? video.height : video.width,
    height: rotated ? video.width : video.height,
    source_fps,
    has_audio: streams.some((s) => s.codec_type === "audio"),
  };
}
type Metadata = Awaited<ReturnType<typeof probe>>;

// FFmpeg cannot backpatch RIFF lengths on a pipe. Wrap the decoded mono PCM ourselves.
function wav(pcm: Buffer) {
  const header = Buffer.alloc(44);
  header.write("RIFF");
  header.writeUInt32LE(pcm.length + 36, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16000, 24);
  header.writeUInt32LE(32000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return `data:audio/wav;base64,${Buffer.concat([header, pcm]).toString("base64")}`;
}

async function readSegment(
  bytes: Buffer,
  info: Metadata,
  call: Item,
  reserve: () => void,
  charge: (bytes: number) => void,
  signal?: AbortSignal,
) {
  const parsed = segment.safeParse(call);
  if (!parsed.success) throw capability("Invalid video interval or frame parameters.");
  const { start_seconds: start, end_seconds, modalities, frames } = parsed.data;
  const duration = Math.min(end_seconds ?? info.duration_seconds, info.duration_seconds) - start;
  if (duration <= 0) throw capability("Request an interval within the clip.");
  const output: {
    frames?: { timestamp_seconds: number; image_url: string }[];
    audio?: { start_seconds: number; audio_url: string };
  } = {};
  if (modalities.includes("frames")) {
    if (!frames) throw capability("Specify the frame rate for this video read.");
    const { crop, size } = frames;
    // Bound dense whole-video reads without sampling only the beginning.
    const fps = Math.min(frames.fps, (4 * maxFrames) / duration);
    const count = Math.ceil(duration * fps - 1e-9);
    const { width, height } = size ?? crop ?? info;
    if (
      count < 1 ||
      !Number.isSafeInteger(count) ||
      width * height > 4096 * 2160 ||
      (crop && (crop.x + crop.width > info.width || crop.y + crop.height > info.height))
    )
      throw capability("Request a smaller crop or resolution within the clip.");
    const filters = [`fps=${fps}:start_time=0:round=up:eof_action=pass`];
    if (crop) filters.push(`crop=${crop.width}:${crop.height}:${crop.x}:${crop.y}:exact=1`);
    if (size) filters.push(`scale=${width}:${height}`);
    // Seek on the original frame grid so fractional rates don't drift between clips.
    const step = Math.max(1, Math.min(maxFrames, Math.floor(maxSeconds * fps)));
    output.frames = [];
    for (let first = 0; first < count; first += step) {
      reserve();
      const limit = Math.min(step, count - first);
      const images = await decode(
        "ffmpeg",
        bytes,
        [
          "-map",
          "0:v:0",
          "-vf",
          filters.join(","),
          "-frames:v",
          String(limit),
          "-threads",
          "2",
          "-c:v",
          "mjpeg",
          "-f",
          "mjpeg",
          "pipe:1",
        ],
        signal,
        start + first / fps,
      );
      let offset = 0;
      while (offset < images.length && output.frames.length < first + limit) {
        const end = images.indexOf(Buffer.from([0xff, 0xd9]), offset);
        if (end < 0) break;
        const image_url = `data:image/jpeg;base64,${images.toString("base64", offset, end + 2)}`;
        charge(image_url.length);
        output.frames.push({
          timestamp_seconds: start + output.frames.length / fps,
          image_url,
        });
        offset = end + 2;
      }
      if (output.frames.length !== first + limit)
        throw capability("Could not decode every requested frame. Try a shorter interval.");
    }
  }
  if (modalities.includes("audio") && info.has_audio) {
    // Join PCM, not WAV headers. Balance windows to avoid a tiny tail at EOF.
    const windows = Math.ceil(duration / maxSeconds);
    const chunks: Buffer[] = [];
    for (let i = 0; i < windows; i++) {
      if (i || !output.frames) reserve();
      const from = Math.round((i / windows) * duration * 16000);
      const until = Math.round(((i + 1) / windows) * duration * 16000);
      const chunk = await decode(
        "ffmpeg",
        bytes,
        [
          "-map",
          "0:a:0",
          "-t",
          String((until - from) / 16000),
          "-ac",
          "1",
          "-ar",
          "16000",
          "-f",
          "s16le",
          "pipe:1",
        ],
        signal,
        start + from / 16000,
      );
      charge(Math.ceil(chunk.length / 3) * 4);
      chunks.push(chunk);
      if (!chunk.length) break;
    }
    const pcm = Buffer.concat(chunks);
    charge("data:audio/wav;base64,".length + Math.ceil(44 / 3) * 4);
    if (pcm.length < 400)
      throw capability("Too little audio in this interval. Request a longer interval.");
    output.audio = { start_seconds: start, audio_url: wav(pcm) };
  }
  if (!output.frames && !output.audio) throw capability("This video has no audio track.");
  return output;
}

export function isVideoCall(item: Item) {
  return item?.type === "video_metadata_call" || item?.type === "video_read_call";
}

export class AstraMedia {
  videos = new Map<string, VideoContent>();
  readonly replay: Item[] = [];
  output: Item[] = [];
  fallback = false;
  private readonly metadata = new Map<string, Metadata>();
  private remaining = maxBytes * 2;
  private calls = 0;
  finished = false;

  private reserve = () => {
    this.signal?.throwIfAborted();
    if (this.calls >= maxCalls || this.finished) {
      this.finished = true;
      throw capability(budgetNote);
    }
    this.calls++;
  };

  private charge = (length: number) => {
    this.remaining -= length;
    if (this.remaining < 0) {
      this.finished = true;
      throw capability(budgetNote);
    }
  };
  constructor(readonly signal?: AbortSignal) {}

  private async source(id: string) {
    this.signal?.throwIfAborted();
    const cached = this.metadata.get(id);
    if (!cached) this.reserve();
    const clip = this.videos.get(id);
    if (!clip) throw capability("Unknown video reference.");
    if (
      clip.data.length > Math.ceil(maxBytes / 3) * 4 ||
      Buffer.byteLength(clip.data, "base64") > maxBytes
    )
      throw capability("Video exceeds 20 MiB. Trim it and retry.");
    const bytes = Buffer.from(clip.data, "base64");
    const info = cached ?? (await probe(bytes, this.signal));
    this.metadata.set(id, info);
    return { info, bytes };
  }

  async outputs(calls: Item[]) {
    const results: Item[] = [];
    for (const call of calls) {
      if (
        typeof call.call_id !== "string" ||
        !call.call_id ||
        call.execution !== "client" ||
        (call.status != null && call.status !== "completed")
      )
        throw capability("Invalid or incomplete client video call.");
      let output;
      try {
        this.signal?.throwIfAborted();
        const id = String(call.video_id);
        if (this.finished) output = budgetNote;
        else if (call.type === "video_metadata_call")
          output = this.metadata.get(id) ?? (await this.source(id)).info;
        else {
          const { info, bytes } = await this.source(id);
          output = await readSegment(bytes, info, call, this.reserve, this.charge, this.signal);
        }
      } catch (error) {
        this.signal?.throwIfAborted();
        output = error instanceof EZCoderAIError ? error.message : "Cannot decode this video.";
      }
      results.push({
        type: `${call.type}_output`,
        execution: "client",
        call_id: call.call_id,
        ...(call.type === "video_read_call" ? { status: "completed" } : {}),
        output,
      });
    }
    if (this.calls >= maxCalls) this.finished = true;
    return results;
  }

  async prepare(input: unknown[], videos: Map<string, VideoContent>) {
    this.videos = videos;
    if (!this.fallback) {
      input.push(...this.replay);
      if (this.finished)
        input.push({ role: "user", content: [{ type: "input_text", text: budgetNote }] });
      return;
    }
    for (const message of input as Item[]) {
      if (message.role !== "user" || !Array.isArray(message.content)) continue;
      const parts: Item[] = [];
      for (const part of message.content as Item[]) {
        if (part.type !== "input_video_reference") {
          parts.push(part);
          continue;
        }
        try {
          if (this.finished) throw capability(budgetNote);
          await this.sample(String(part.video_id), parts);
        } catch (error) {
          this.signal?.throwIfAborted();
          if (!(error instanceof EZCoderAIError)) throw error;
          parts.push({
            type: "input_text",
            text: `Video ${part.video_id} sampling stopped: ${error.message}`,
          });
        }
      }
      message.content = parts;
    }
  }

  private async sample(id: string, parts: Item[]) {
    const { info, bytes } = await this.source(id);
    const ratio = Math.min(1, 768 / Math.max(info.width, info.height));
    // Use contiguous clips where possible, spaced excerpts for exceptionally long files.
    const windows = Math.min(8, Math.ceil(info.duration_seconds / 90));
    const span = Math.min(info.duration_seconds / windows, 90);
    for (let i = 0; i < windows; i++) {
      const start = windows === 1 ? 0 : (i * (info.duration_seconds - span)) / (windows - 1);
      const end = start + span;
      const result = await readSegment(
        bytes,
        info,
        {
          start_seconds: start,
          end_seconds: end,
          modalities: ["frames", "audio"],
          frames: {
            fps: Math.min(2, 16 / span),
            size: {
              width: Math.max(1, Math.round(info.width * ratio)),
              height: Math.max(1, Math.round(info.height * ratio)),
            },
          },
        },
        this.reserve,
        this.charge,
        this.signal,
      );
      parts.push({
        type: "input_text",
        text: `Sampled video ${id} (${start}s to ${end}s of ${info.duration_seconds}s). ${info.has_audio ? "Soundtrack follows the frames." : "No audio track."}`,
      });
      for (const frame of result.frames ?? []) {
        parts.push(
          { type: "input_text", text: `Frame at ${frame.timestamp_seconds}s:` },
          { type: "input_image", image_url: frame.image_url, detail: "auto" },
        );
      }
      if (result.audio) parts.push({ type: "input_audio", audio_url: result.audio.audio_url });
    }
  }
}

export async function* withAstraMedia(
  options: StreamOptions,
  run: (options: StreamOptions, media?: AstraMedia) => Round,
): Round {
  if (options.model !== "gpt-6.3-astra") return yield* run(options);
  const media = new AstraMedia(options.signal);
  const commentary: ContentPart[] = [];
  let previous: StreamResponse | undefined;
  for (let round = 0; ; round++) {
    media.output = [];
    let response: StreamResponse;
    let started = false;
    try {
      const stream = run(options, media);
      for (;;) {
        const next = await stream.next();
        if (next.done) {
          response = next.value;
          break;
        }
        if (next.value.type !== "done") {
          started = true;
          yield next.value;
        }
      }
    } catch (error) {
      options.signal?.throwIfAborted();
      if (
        !(error instanceof ProviderError) ||
        started ||
        (error.statusCode != null && ![400, 422].includes(error.statusCode))
      )
        throw error;
      const cause = error.cause as Item | undefined;
      const detail = [cause?.code, cause?.param, error.message].filter(Boolean).join(" ");
      const rejected =
        /unsupported|not (?:supported|allowed|enabled|available)|does not support|invalid (?:value|type)|unknown (?:tool|type|variant)/i.test(
          detail,
        );
      const videoRejected = /video_read|input_video_reference|\bvideo\b/i.test(detail);
      if (rejected && !videoRejected && /input_audio|\baudio\b/i.test(detail))
        throw capability(
          "This OpenAI endpoint rejected audio input. Remove the recording or use an audio-capable endpoint.",
        );
      if (!rejected || !videoRejected || !options.accountId || !media.videos.size || round !== 0)
        throw error;
      media.fallback = true;
      continue;
    }
    if (previous) {
      const usage = response.usage;
      for (const key of ["inputTokens", "outputTokens", "cacheRead", "cacheWrite"] as const) {
        if (previous.usage[key]) usage[key] = (usage[key] ?? 0) + previous.usage[key];
      }
    }
    const calls = media.output.filter(isVideoCall);
    if (calls.length && response.stopReason !== "tool_use" && response.stopReason !== "end_turn") {
      if (Array.isArray(response.message.content))
        response.message.content = response.message.content.filter(
          (p) => p.type !== "raw" || p.origin !== "openai:astra",
        );
    }
    const content = response.message.content;
    const parts: ContentPart[] =
      typeof content === "string" ? (content ? [{ type: "text", text: content }] : []) : content;
    if (
      calls.length &&
      (response.stopReason === "tool_use" || response.stopReason === "end_turn")
    ) {
      if (media.finished) throw capability("Unexpected video call after video sampling completed.");
      const results = await media.outputs(calls);
      if (round >= 7) media.finished = true;
      if (response.stopReason === "end_turn") {
        media.replay.push(...media.output, ...results);
        commentary.push(...parts.filter((p) => p.type === "text"));
        previous = response;
        continue;
      }
      // Parallel functions need their results from the agent before we can continue.
      for (const item of results) parts.push({ type: "raw", origin: "openai:astra", data: item });
    }
    if (commentary.length) response.message.content = [...commentary, ...parts];
    yield { type: "done", stopReason: response.stopReason };
    return response;
  }
}
