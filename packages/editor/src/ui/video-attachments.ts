import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export interface EditorAttachment {
  kind: string;
  fileName: string;
  filePath: string;
  data: string;
}

function videoPath(video: EditorAttachment): string | undefined {
  if (video.filePath) return video.filePath;
  if (!video.data) return undefined;
  const ext = path.extname(video.fileName);
  const file = path.join(
    tmpdir(),
    `ezeditor-video-${randomUUID()}${/^\.\w+$/.test(ext) ? ext : ".mp4"}`,
  );
  try {
    writeFileSync(file, Buffer.from(video.data, "base64"), { flag: "wx", mode: 0o600 });
    return file;
  } catch {
    return undefined;
  }
}

export function routeEditorVideos(
  display: string,
  prompt: string,
  attachments: EditorAttachment[],
) {
  const labels = [display];
  const lines = [prompt];
  for (const video of attachments) {
    if (video.kind !== "video") continue;
    const file = videoPath(video);
    labels.push(`[Video: ${video.fileName}${file ? "" : " — unavailable"}]`);
    lines.push(
      file
        ? `Attached video (use this exact path with editing tools): ${file}`
        : `Attached video unavailable: ${video.fileName}`,
    );
  }
  return {
    displayText: labels.filter(Boolean).join(" "),
    agentText: lines.filter(Boolean).join("\n\n"),
  };
}
