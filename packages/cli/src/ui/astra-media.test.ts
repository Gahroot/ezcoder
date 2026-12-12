import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { stream } from "@prestyj/ai";
import { agentLoop } from "@prestyj/agent";
import { createTools } from "@prestyj/engine";
import { getModel, getVideoByteLimit } from "@prestyj/core";
import { createReadTool } from "@prestyj/engine/internal/tools/read.js";
import { readMediaFile } from "@prestyj/engine/internal/utils/image.js";
import { expect, it, vi } from "vitest";
import { buildUserContentWithAttachments } from "./prompt-routing.js";

function ffmpeg(args: string[], input?: Buffer) {
  return execFileSync("ffmpeg", ["-nostdin", "-loglevel", "error", ...args], {
    input,
    timeout: 10000,
    killSignal: "SIGKILL",
  });
}

function completed(...output: unknown[]) {
  return new Response(
    `data: ${JSON.stringify({ type: "response.completed", response: { output } })}\n\n`,
  );
}

function decode(url: string, format: string, args: string[] = []) {
  return ffmpeg(
    ["-i", "pipe:0", ...args, "-f", format, "pipe:1"],
    Buffer.from(url.split(",")[1], "base64"),
  );
}

it("routes attached sound and video through read and returns the requested synchronized interval", async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "astra-read-"));
  try {
    const wav = path.join(cwd, "tone.wav");
    const mp4 = path.join(cwd, "colors.mp4");
    // Both the color change and the tone start at 1s.
    ffmpeg([
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=500:duration=1:sample_rate=16000",
      "-af",
      "adelay=1000",
      wav,
    ]);
    ffmpeg([
      "-f",
      "lavfi",
      "-i",
      "color=red:s=64x64:r=10:d=2,drawbox=color=blue:t=fill:enable='gte(n,10)'",
      "-i",
      wav,
      "-t",
      "2",
      "-c:v",
      "mpeg4",
      "-c:a",
      "aac",
      mp4,
    ]);
    const model = getModel("gpt-6.3-astra-fast")!;
    const attachments = await Promise.all([wav, mp4].map(readMediaFile));
    const content = buildUserContentWithAttachments(
      "Describe",
      attachments,
      !!model.supportsImages,
      !!model.supportsVideo,
      model.provider,
      model.supportsAudio,
    );
    const read = createReadTool(
      cwd,
      undefined,
      undefined,
      undefined,
      getVideoByteLimit(model.id),
      model.supportsAudio,
    );
    const calls = attachments.map(({ filePath }, i) => ({
      type: "tool_call" as const,
      id: `call_${i}|fc_${i}`,
      name: "read",
      args: { file_path: filePath },
    }));
    const results = await Promise.all(
      calls.map(async ({ args, id }) => {
        expect(content).toContainEqual({
          type: "text",
          text: expect.stringContaining(args.file_path),
        });
        const result = await read.execute(args, {
          signal: new AbortController().signal,
          toolCallId: id,
        });
        if (typeof result === "string") throw new Error(result);
        return { type: "tool_result" as const, toolCallId: id, content: result.content };
      }),
    );
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        completed({
          type: "video_read_call",
          execution: "client",
          id: "vr_1",
          call_id: "segment",
          video_id: "clip_1",
          status: "completed",
          start_seconds: 0.5,
          end_seconds: 1.5,
          modalities: ["frames", "audio"],
          frames: { fps: 2 },
        }),
      )
      .mockResolvedValueOnce(completed());
    vi.stubGlobal("fetch", fetch);
    const options = {
      provider: model.provider,
      model: model.id,
      supportsVideo: model.supportsVideo,
      apiKey: "test",
    };
    await stream({
      ...options,
      tools: [read],
      messages: [
        { role: "user", content },
        { role: "assistant", content: calls },
        { role: "tool", content: results },
      ],
    }).response;
    expect(fetch).toHaveBeenCalledTimes(2);
    const body = fetch.mock.calls[0][1].body;
    expect(body).toContain(`data:audio/wav;base64,${await readFile(wav, "base64")}`);
    expect(body).not.toContain(await readFile(mp4, "base64"));
    const { output } = JSON.parse(fetch.mock.calls[1][1].body).input.at(-1);
    expect(output.frames).toMatchObject([{ timestamp_seconds: 0.5 }, { timestamp_seconds: 1 }]);
    const pixels = output.frames.map((frame: { image_url: string }) =>
      decode(frame.image_url, "rawvideo", ["-pix_fmt", "rgb24"]),
    );
    expect(pixels[0][0]).toBeGreaterThan(230);
    expect(pixels[1][2]).toBeGreaterThan(230);
    expect(output.audio.start_seconds).toBe(0.5);
    const pcm = decode(output.audio.audio_url, "s16le");
    expect(pcm.length).toBe(32000);
    const samples = new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length / 2);
    const onset = samples.findIndex((v) => Math.abs(v) > 1000);
    expect(Math.abs(onset - 8000)).toBeLessThan(160);
    expect(samples.slice(9000).filter((v) => Math.abs(v) > 1000).length).toBeGreaterThan(4000);
  } finally {
    vi.unstubAllGlobals();
    await rm(cwd, { recursive: true, force: true });
  }
}, 30000);

function toolCall(name: string, args: Record<string, string>) {
  const item = {
    type: "function_call",
    id: `fc_${name}`,
    call_id: `call_${name}`,
    name,
    arguments: JSON.stringify(args),
  };
  return new Response(
    [
      { type: "response.output_item.done", item },
      { type: "response.completed", response: { output: [item] } },
    ]
      .map((event) => `data: ${JSON.stringify(event)}\n\n`)
      .join(""),
  );
}

it("lets the agent discover and inspect a project video without an attachment", async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "astra-folder-"));
  const model = getModel("gpt-6.3-astra")!;
  const host = await createTools(cwd, {
    provider: model.provider,
    model: model.id,
    lspDiagnostics: false,
    editImpact: false,
  });
  try {
    await mkdir(path.join(cwd, "clips"));
    const file = "clips/team demo.mp4";
    ffmpeg([
      "-f",
      "lavfi",
      "-i",
      "color=green:s=64x64:d=2",
      "-f",
      "lavfi",
      "-i",
      "sine=duration=2",
      "-t",
      "2",
      "-c:v",
      "mpeg4",
      "-c:a",
      "aac",
      path.join(cwd, file),
    ]);
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(toolCall("ls", { path: "clips" }))
      .mockResolvedValueOnce(toolCall("read", { file_path: file }))
      .mockResolvedValueOnce(
        completed({
          type: "video_read_call",
          execution: "client",
          id: "vr_1",
          call_id: "interval",
          video_id: "clip_1",
          status: "completed",
          start_seconds: 1,
          end_seconds: 1.5,
          modalities: ["frames", "audio"],
          frames: { fps: 2 },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          'data: {"type":"response.output_item.added","item":{"type":"message","id":"msg_1","role":"assistant"}}\n\ndata: {"type":"response.output_text.delta","item_id":"msg_1","delta":"The clip has a tone."}\n\ndata: {"type":"response.completed","response":{"output":[]}}\n\n',
        ),
      );
    vi.stubGlobal("fetch", fetch);
    const turns = agentLoop(
      [{ role: "user", content: "Watch the video in clips and check its soundtrack." }],
      {
        provider: model.provider,
        model: model.id,
        supportsVideo: model.supportsVideo,
        apiKey: "test",
        maxTurns: 4,
        tools: host.tools.filter((t) => ["read", "ls"].includes(t.name)),
      },
    );
    const previews: string[] = [];
    for await (const event of turns) {
      if (event.type === "tool_call_end") previews.push(event.result);
      if (event.type === "error") throw new Error(String(event.error));
    }
    expect(previews).toEqual([
      expect.stringContaining("team demo.mp4"),
      expect.stringContaining("[video video/mp4]"),
    ]);
    expect(fetch).toHaveBeenCalledTimes(4);
    const bodies = fetch.mock.calls.map((call) => JSON.parse(call[1].body));
    expect(bodies[0].tools).toContainEqual(
      expect.objectContaining({ name: "read", description: expect.stringContaining("soundtrack") }),
    );
    expect(JSON.stringify(bodies[1].input)).toContain("team demo.mp4");
    expect(JSON.stringify(bodies[2].input)).toContain("input_video_reference");
    const { output } = bodies[3].input.at(-1);
    expect(output.frames).toMatchObject([{ timestamp_seconds: 1 }]);
    expect(output.audio.start_seconds).toBe(1);
    expect(decode(output.audio.audio_url, "s16le").length).toBe(16000);
    expect(JSON.stringify(bodies)).not.toContain(await readFile(path.join(cwd, file), "base64"));
  } finally {
    vi.unstubAllGlobals();
    host.processManager.shutdownAll();
    await rm(cwd, { recursive: true, force: true });
  }
}, 30000);
