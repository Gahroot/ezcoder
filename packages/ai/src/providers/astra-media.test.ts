import * as zstd from "@bokuweb/zstd-wasm";
import { execFileSync } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";
import { stream } from "../stream.js";
import { AstraMedia } from "./astra-media.js";

function clip(sound = true, seconds = 2) {
  const data = execFileSync(
    "ffmpeg",
    [
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      `testsrc=size=96x64:duration=${seconds}:rate=10`,
      ...(sound ? ["-f", "lavfi", "-i", `sine=frequency=500:duration=${seconds}`] : []),
      "-c:v",
      "mpeg4",
      "-movflags",
      "frag_keyframe+delay_moov",
      "-f",
      "mp4",
      "pipe:1",
    ],
    { maxBuffer: 8 * 1024 * 1024, timeout: 15000, killSignal: "SIGKILL" },
  );
  return { type: "video" as const, mediaType: "video/mp4", data: data.toString("base64") };
}
const meta = {
  type: "video_metadata_call",
  execution: "client",
  id: "vm_1",
  call_id: "call_1",
  video_id: "clip_1",
};
const read = {
  ...meta,
  type: "video_read_call",
  id: "vr_2",
  call_id: "call_2",
  status: "completed",
  start_seconds: 0.5,
  end_seconds: 1.5,
  modalities: ["frames", "audio"],
  frames: { fps: 2, crop: { x: 2, y: 2, width: 80, height: 60 }, size: { width: 40, height: 30 } },
  compression: 0.05,
};
function sse(...output: Record<string, unknown>[]) {
  const events = [
    ...output.map((item) => ({ type: "response.output_item.done", item })),
    {
      type: "response.completed",
      response: {
        output,
        usage: { input_tokens: 15, output_tokens: 3, input_tokens_details: { cached_tokens: 5 } },
      },
    },
  ];
  return new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""));
}
const options = {
  provider: "openai" as const,
  model: "gpt-6.3-astra",
  apiKey: "test",
  supportsVideo: true,
};
describe("Astra client media", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });
  it("replays ordered metadata, segment and reasoning exactly once, aggregating usage", async () => {
    const reasoning = { type: "reasoning", id: "rs_1", encrypted_content: "opaque", summary: [] };
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(sse(reasoning, meta))
      .mockResolvedValueOnce(
        sse(read, { ...read, modalities: ["audio"], call_id: "call_3", id: "vr_3" }),
      )
      .mockResolvedValueOnce(sse());
    vi.stubGlobal("fetch", fetch);
    const video = clip();
    const result = stream({ ...options, messages: [{ role: "user", content: [video] }] });
    const events = [];
    for await (const event of result) events.push(event.type);
    expect(events).toEqual(["done"]);
    expect((await result.response).usage).toEqual({
      inputTokens: 30,
      outputTokens: 9,
      cacheRead: 15,
    });
    const { input } = JSON.parse(fetch.mock.calls[2][1].body);
    expect(input.slice(1, 4)).toMatchObject([
      reasoning,
      meta,
      {
        type: "video_metadata_call_output",
        call_id: "call_1",
        output: { width: 96, height: 64, source_fps: 10, has_audio: true },
      },
    ]);
    expect(input[4]).toEqual(read);
    expect(input[6]).toMatchObject({
      type: "video_read_call_output",
      call_id: "call_2",
      output: {
        frames: [
          {
            timestamp_seconds: 0.5,
            image_url: expect.stringMatching(/^data:image\/jpeg;base64,/u),
          },
          { timestamp_seconds: 1 },
        ],
        audio: {
          start_seconds: 0.5,
          audio_url: expect.stringMatching(/^data:audio\/wav;base64,UklG/u),
        },
      },
    });
    expect(input[7].call_id).toBe("call_3");
    expect(input[7].output.frames).toBeUndefined();
    expect(input[7].output.audio).toBeDefined();
    expect(JSON.stringify(input)).not.toContain(video.data);
  });
  it("returns frames without invented sound and rejects invalid references and splits dense reads", async () => {
    const media = new AstraMedia();
    media.videos.set("clip_1", clip(false));
    const outputs = await media.outputs([
      read,
      { ...read, video_id: "file:///private" },
      { ...read, frames: { fps: 60 }, start_seconds: 0 },
    ]);
    expect(outputs[0].output).toHaveProperty("frames");
    expect(outputs[0].output).not.toHaveProperty("audio");
    expect(outputs[1].output).toBe("Unknown video reference.");
    expect(outputs[2].output).toHaveProperty("frames.length", 90);
    expect(outputs[2].output).toHaveProperty("frames.64.timestamp_seconds", 64 / 60);
  });
  it("splits long reads across frame and audio boundaries on the original timeline", async () => {
    const media = new AstraMedia();
    media.videos.set("clip_1", clip(true, 125));
    const [{ output }] = await media.outputs([
      { ...read, start_seconds: 1, end_seconds: 124, frames: { fps: 1 } },
    ]);
    expect(output).toHaveProperty("frames.length", 123);
    expect(output).toHaveProperty("frames.64.timestamp_seconds", 65);
    expect(output).toHaveProperty("frames.122.timestamp_seconds", 123);
    expect(output).toHaveProperty("audio.start_seconds", 1);
    const wav = Buffer.from(
      (output as { audio: { audio_url: string } }).audio.audio_url.split(",")[1],
      "base64",
    );
    expect(wav.readUInt32LE(40)).toBe(123 * 32000);
    expect(wav.length).toBe(44 + 123 * 32000);
    const fallback = new AstraMedia();
    fallback.fallback = true;
    const input = [
      { role: "user", content: [{ type: "input_video_reference", video_id: "clip_1" }] },
    ];
    await fallback.prepare(input, media.videos);
    expect(input[0].content.filter((p) => p.type === "input_audio")).toHaveLength(2);
    expect(input[0].content.filter((p) => p.type === "input_image")).toHaveLength(32);
  }, 20000);
  it("returns a final answer instead of aborting on a batch over the local budget", async () => {
    const calls = Array.from({ length: 18 }, (_, i) => ({
      ...read,
      id: `vr_${i}`,
      call_id: `c_${i}`,
      modalities: ["frames"],
      frames: { fps: 1 },
    }));
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(sse(...calls))
      .mockResolvedValueOnce(sse());
    vi.stubGlobal("fetch", fetch);
    await stream({ ...options, messages: [{ role: "user", content: [clip(false)] }] }).response;
    expect(fetch).toHaveBeenCalledTimes(2);
    const body = JSON.parse(fetch.mock.calls[1][1].body);
    expect(body.tools ?? []).not.toContainEqual(expect.objectContaining({ type: "video_read" }));
    const results = body.input.filter((p: { type: string }) => p.type === "video_read_call_output");
    expect(results).toHaveLength(18);
    expect(results[0].output.frames).toHaveLength(1);
    expect(results.at(-1).output).toMatch(/sampling is complete/);
  }, 20000);
  it("stops on cancellation and explains missing tools without exposing paths", async () => {
    const controller = new AbortController();
    const media = new AstraMedia(controller.signal);
    media.videos.set("clip_1", clip(false));
    vi.stubEnv("PATH", "");
    expect((await media.outputs([meta]))[0].output).toMatch(/Install FFmpeg/);
    controller.abort();
    await expect(media.outputs([meta])).rejects.toMatchObject({ name: "AbortError" });
  });
  it("falls back once on explicit Codex rejection without changing billing or dropping audio", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { message: "Unsupported tool: video_read" } }), {
          status: 400,
        }),
      )
      .mockResolvedValueOnce(sse());
    vi.stubGlobal("fetch", fetch);
    const video = clip();
    await stream({
      ...options,
      model: "gpt-6.3-astra-fast",
      accountId: "account",
      messages: [{ role: "user", content: [video] }],
    }).response;
    expect(fetch).toHaveBeenCalledTimes(2);
    const [url, init] = fetch.mock.calls[1];
    expect(url).toBe("https://chatgpt.com/backend-api/codex/responses");
    expect(init.headers["chatgpt-account-id"]).toBe("account");
    const raw = new TextDecoder().decode(zstd.decompress(init.body));
    expect(raw).not.toContain(video.data);
    expect(raw).not.toMatch(/video_read|input_video_reference/);
    const body = JSON.parse(raw);
    expect(body.service_tier).toBe("priority");
    const parts = body.input[0].content;
    expect(parts[0].text).toMatch(/Sampled video/);
    expect(parts[3].text).toBe("Frame at 0.5s:");
    expect(parts[4].image_url).toMatch(/^data:image\/jpeg/);
    expect(parts.at(-1).audio_url).toMatch(/^data:audio\/wav;base64,UklG/);
  });
  it("accepts follow-ups after fallback exhausts its budget without replaying old clips", async () => {
    const rejectVideo = () =>
      new Response(JSON.stringify({ error: { message: "Unsupported tool: video_read" } }), {
        status: 400,
      });
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(rejectVideo())
      .mockResolvedValueOnce(sse())
      .mockResolvedValueOnce(rejectVideo())
      .mockResolvedValueOnce(sse());
    vi.stubGlobal("fetch", fetch);
    const video = clip(false);
    const history = [{ role: "user" as const, content: Array(18).fill(video) }];
    const request = { ...options, accountId: "account" };
    const first = await stream({ ...request, messages: history }).response;
    const body = (i: number) => {
      const payload = fetch.mock.calls[i][1].body;
      return typeof payload === "string"
        ? payload
        : new TextDecoder().decode(zstd.decompress(payload));
    };
    expect(body(1)).toContain("sampling is complete");
    expect(body(1)).toContain("input_image");
    vi.stubEnv("PATH", "");
    await stream({
      ...request,
      messages: [...history, first.message, { role: "user", content: "What about the next link?" }],
    }).response;
    expect(body(3)).toContain("What about the next link?");
    expect(body(3)).not.toMatch(
      /video_read|input_video_reference|input_image|sampling stopped|Install FFmpeg/,
    );
    expect(history[0].content[0]).toBe(video);
  }, 20000);
  it("preserves parallel function calls until their matching tool results are available", async () => {
    const fn = {
      type: "function_call",
      name: "read",
      arguments: '{"path":"file"}',
      id: "fc_3",
      call_id: "call_3",
    };
    const fetch = vi.fn().mockResolvedValueOnce(sse(meta, fn)).mockResolvedValueOnce(sse());
    vi.stubGlobal("fetch", fetch);
    const user = { role: "user" as const, content: [clip()] };
    const first = await stream({ ...options, messages: [user] }).response;
    expect(first.stopReason).toBe("tool_use");
    expect(fetch).toHaveBeenCalledTimes(1);
    await stream({
      ...options,
      messages: [
        user,
        first.message,
        {
          role: "tool",
          content: [{ type: "tool_result", toolCallId: "call_3|fc_3", content: "result" }],
        },
      ],
    }).response;
    expect(JSON.parse(fetch.mock.calls[1][1].body).input.slice(1)).toMatchObject([
      meta,
      { ...fn, call_id: "fc_call_3" },
      { type: "video_metadata_call_output", call_id: "call_1", output: { has_audio: true } },
      { type: "function_call_output", call_id: "fc_call_3", output: "result" },
    ]);
  });
  it("bounds excessive calls and disallows playlist inputs", async () => {
    const media = new AstraMedia();
    media.videos.set("clip_1", {
      type: "video",
      mediaType: "video/mp4",
      data: Buffer.from(
        "#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10,\nfile:///not-authorized.ts\n#EXT-X-ENDLIST",
      ).toString("base64"),
    });
    expect((await media.outputs([meta]))[0].output).toBe(
      "Video decoding failed or exceeded the local limit. Try a shorter MP4.",
    );
    const results = await media.outputs(Array(16).fill({ ...meta, video_id: "invalid" }));
    expect(results.at(-1)?.output).toMatch(/sampling is complete/);
    expect(media.finished).toBe(true);
  });
  it("does not fall back for API keys or silently drop rejected audio", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { message: "Unsupported video_read" } }), {
          status: 400,
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { message: "input_audio is not supported" } }), {
          status: 400,
        }),
      );
    vi.stubGlobal("fetch", fetch);
    await expect(
      stream({ ...options, messages: [{ role: "user", content: [clip()] }] }).response,
    ).rejects.toThrow(/Unsupported video_read/);
    await expect(
      stream({
        ...options,
        accountId: "account",
        messages: [
          { role: "user", content: [{ type: "audio", mediaType: "audio/wav", data: "UklGRg==" }] },
        ],
      }).response,
    ).rejects.toThrow(/rejected audio/);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
