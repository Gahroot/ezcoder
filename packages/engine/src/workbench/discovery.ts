import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import path from "node:path";
import { discoverWorkbenchProject } from "./project.js";
import { parseWorkbenchCatalog } from "./run.js";

const MAX_INPUT = 256 * 1024;

export async function readWorkbenchJSON(stream: AsyncIterable<Buffer | string>): Promise<unknown> {
  const pieces: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += bytes.byteLength;
    if (size > MAX_INPUT) throw new Error("Workbench JSON is limited to 256 KiB.");
    pieces.push(bytes);
  }
  return JSON.parse(Buffer.concat(pieces).toString("utf8")) as unknown;
}

export async function readWorkbenchFile(file: string): Promise<unknown> {
  // Refuse pipes, devices and symlinks, including if changed after lstat on POSIX.
  const info = await lstat(file);
  if (!info.isFile() || info.size > MAX_INPUT)
    throw new Error("Expected a small regular JSON file.");
  const modes = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0);
  const fd = await open(file, modes);
  try {
    if (!(await fd.stat()).isFile()) throw new Error("Expected a regular JSON file.");
    return await readWorkbenchJSON(fd.createReadStream({ autoClose: false }));
  } finally {
    await fd.close();
  }
}

export async function inspectWorkbenchProject(cwd: string) {
  const project = await discoverWorkbenchProject(cwd);
  const catalog = project.catalog
    ? parseWorkbenchCatalog(await readWorkbenchFile(project.catalog))
    : undefined;
  const eyes = await lstat(path.join(cwd, ".ezcoder", "eyes", "manifest.json")).then(
    (info) => info.isFile(),
    () => false,
  );
  return {
    catalog,
    info: {
      ...project,
      guidance:
        "URL hints are not verified. Start the isolated dev app on the machine running Workbench, use the listening origin it reports, and check an app-specific visible marker before interacting.",
      actions: Object.keys(catalog?.actions ?? {}),
      fixtures: Object.keys(catalog?.fixtures ?? {}),
      domain: Object.keys(catalog?.domain ?? {}),
      ...(catalog?.appActions && { appActions: Object.keys(catalog.appActions) }),
      independentVerification: {
        browser: "browser",
        eyes: eyes ? "ezcoder-eyes list" : "ezcoder-eyes detect",
      },
    },
  };
}
