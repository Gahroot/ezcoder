import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { normalizeIngestUrl } from "@prestyj/pixel";

export interface PixelProject {
  name: string;
  path: string;
  secret?: string;
  ingestUrl?: string;
}

export interface PixelProjectOptions {
  homeDir?: string;
  ingestUrl?: string;
  fetchFn?: typeof fetch;
}

export function readPixelProjects(homeDir = homedir()): Record<string, PixelProject> {
  const path = join(homeDir, ".ezcoder", "projects.json");
  if (!existsSync(path)) return {};
  try {
    const map = JSON.parse(readFileSync(path, "utf8"));
    if (!map || typeof map !== "object" || Array.isArray(map)) throw new Error("invalid registry");
    return map as Record<string, PixelProject>;
  } catch (cause) {
    throw new Error(`Cannot read Pixel project registry: ${path}`, { cause });
  }
}

export function pixelProjectBackend(project: PixelProject, explicit?: string): string {
  // A saved project credential is only sent to the backend that issued it.
  const url = project.ingestUrl ?? explicit;
  if (!url) {
    throw new Error(
      "backend URL not saved — confirm the original URL and set ingestUrl for this project in ~/.ezcoder/projects.json",
    );
  }
  return normalizeIngestUrl(url);
}

export function pixelProjectHeaders(secret: string): { authorization: string } {
  return { authorization: `Bearer ${secret}` };
}

export function pixelErrorUrl(backend: string, errorId: string): string {
  return `${backend}/api/errors/${encodeURIComponent(errorId)}`;
}

/** Delete exactly the selected error with its owning project's credential. */
export async function deletePixelError(
  entry: { projectId: string; errorId: string },
  opts: PixelProjectOptions = {},
): Promise<void> {
  const projects = readPixelProjects(opts.homeDir);
  const project = Object.hasOwn(projects, entry.projectId) ? projects[entry.projectId] : undefined;
  if (!project?.secret) throw new Error("Project management access is missing");
  const backend = pixelProjectBackend(project, opts.ingestUrl);
  const response = await (opts.fetchFn ?? fetch)(pixelErrorUrl(backend, entry.errorId), {
    method: "DELETE",
    headers: pixelProjectHeaders(project.secret),
    redirect: "error",
  });
  if (!response.ok) throw new Error(`Backend rejected the deletion (${response.status})`);
}
