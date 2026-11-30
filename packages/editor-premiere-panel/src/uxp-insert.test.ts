import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const commandsDir = new URL("../panel-uxp/commands/", import.meta.url);

// UXP loads these scripts as CommonJS despite the surrounding npm package
// being ESM. Stub only the host API and execute the actual command dispatcher.
function loadCommands(premiere: unknown) {
  function load(file: string): unknown {
    if (file === "premierepro") return premiere;
    const url = new URL(file, commandsDir);
    const module = { exports: {} };
    runInNewContext(readFileSync(url, "utf8"), { module, require: load }, url.pathname);
    return module.exports;
  }
  return load("index.js") as {
    handle(method: "insert_clip_on_track", params: Record<string, unknown>): Promise<unknown>;
  };
}

function mockHost({ audioCount = 3, videoCount = 2, name = "clip.wav" } = {}) {
  const frameTicks = 8_467_200_000;
  const time = (frame: number) => ({ ticks: String(frame * frameTicks) });
  const item = { name };
  const mediaPath = `/media/${name}`;
  const root = { getItems: vi.fn(async () => [item]) };
  function makeClip(ticks: string, projectItem: { name: string }) {
    return {
      getStartTime: async () => ({ ticks }),
      getEndTime: async () => ({ ticks: String(Number(ticks) + 8 * frameTicks) }),
      getProjectItem: async () => projectItem,
    };
  }
  // A later clip already exists; readback must identify the inserted clip,
  // not assume it's the final item on the track.
  const audioClips = [makeClip(time(300).ticks, { name: "other.wav" })];
  const videoClips = [makeClip(time(300).ticks, { name: "other.mp4" })];
  const audioTrack = { getTrackItems: vi.fn(async () => audioClips) };
  const videoTrack = { getTrackItems: vi.fn(async () => videoClips) };
  const sequence = {
    getAudioTrackCount: vi.fn(async () => audioCount),
    getVideoTrackCount: vi.fn(async () => videoCount),
    getAudioTrack: vi.fn(async () => audioTrack),
    getVideoTrack: vi.fn(async () => videoTrack),
    getTimebase: vi.fn(async () => frameTicks),
  };
  const project = {
    getActiveSequence: vi.fn(async () => sequence),
    getRootItem: vi.fn(async () => root),
    importFiles: vi.fn(async () => true),
    lockedAccess: (fn: () => void) => fn(),
    executeTransaction: (fn: (compound: { addAction: (action: () => void) => void }) => void) =>
      fn({ addAction: (action) => action() }),
  };
  const createInsertProjectItemAction = vi.fn(
    (projectItem: { name: string }, tickTime: { ticks: string }) => () => {
      const destination = projectItem.name.endsWith(".wav") ? audioClips : videoClips;
      destination.unshift(makeClip(tickTime.ticks, projectItem));
    },
  );
  const { handle } = loadCommands({
    Project: { getActiveProject: async () => project },
    TickTime: { createWithTicks: (ticks: string) => ({ ticks }) },
    SequenceEditor: { getEditor: () => ({ createInsertProjectItemAction }) },
  });
  return {
    insert: (params: Record<string, unknown>) =>
      handle("insert_clip_on_track", { mediaPath, recordFrame: 42, ...params }),
    sequence,
    project,
    root,
    item,
    audioTrack,
    videoTrack,
    createInsertProjectItemAction,
    time,
  };
}

describe("Premiere UXP insert_clip_on_track", () => {
  it("places an SFX on A3 even when V3 does not exist", async () => {
    const host = mockHost();
    await expect(host.insert({ mediaKind: "audio", track: 3 })).resolves.toMatchObject({
      id: "clip.wav:2:0",
      trackKind: "audio",
      track: 3,
      startFrame: 42,
      endFrame: 50,
    });
    expect(host.sequence.getAudioTrack).toHaveBeenCalledWith(2);
    expect(host.sequence.getVideoTrack).not.toHaveBeenCalled();
    expect(host.project.importFiles).toHaveBeenCalledWith(
      ["/media/clip.wav"],
      true,
      host.root,
      false,
    );
    expect(host.createInsertProjectItemAction).toHaveBeenCalledWith(
      host.item,
      host.time(42),
      0,
      2,
      true,
    );
    expect(host.audioTrack.getTrackItems).toHaveBeenCalledOnce();
    expect(host.videoTrack.getTrackItems).not.toHaveBeenCalled();
  });

  it("keeps existing video callers on their requested video track and frame", async () => {
    const host = mockHost({ name: "broll.mp4" });
    await expect(host.insert({ track: 2 })).resolves.toMatchObject({
      trackKind: "video",
      track: 2,
      startFrame: 42,
      endFrame: 50,
    });
    expect(host.sequence.getVideoTrack).toHaveBeenCalledWith(1);
    expect(host.sequence.getAudioTrack).not.toHaveBeenCalled();
    expect(host.createInsertProjectItemAction).toHaveBeenCalledWith(
      host.item,
      host.time(42),
      1,
      0,
      true,
    );
  });

  it("reports a missing A3 without falling back to an existing V3", async () => {
    const host = mockHost({ audioCount: 2, videoCount: 3 });
    await expect(host.insert({ mediaKind: "audio", track: 3 })).rejects.toThrow(/Audio track A3/);
    expect(host.sequence.getVideoTrack).not.toHaveBeenCalled();
    expect(host.project.importFiles).not.toHaveBeenCalled();
    expect(host.createInsertProjectItemAction).not.toHaveBeenCalled();
  });

  it("reports failed import and failed readback rather than returning an unrelated clip", async () => {
    const host = mockHost();
    host.project.importFiles.mockResolvedValueOnce(false);
    await expect(host.insert({ mediaKind: "audio", track: 3 })).rejects.toThrow(/Could not import/);
    host.createInsertProjectItemAction.mockReturnValueOnce(() => {});
    await expect(host.insert({ mediaKind: "audio", track: 3 })).rejects.toThrow(/A3 at frame 42/);
  });
});
