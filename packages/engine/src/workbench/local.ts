import { chmod, lstat, mkdir, readdir, rm, appendFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { CookieJar } from "./client.js";
import { readWorkbenchFile } from "./discovery.js";

/** Local-only Workbench state under `.ezcoder/workbench/`: sessions (0600) and run records. */

const NAME = /^[A-Za-z0-9][\w.-]{0,63}$/;

export const workbenchDir = (cwd: string, ...parts: string[]) =>
  path.join(cwd, ".ezcoder", "workbench", ...parts);

/** Private directory that git ignores even before `adopt` edits the project's .gitignore. */
async function privateDir(dir: string): Promise<string> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeFile(path.join(dir, ".gitignore"), "*\n", { flag: "wx" }).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    },
  );
  return dir;
}

const sessionSchema = z.object({
  version: z.literal(1),
  origin: z.string().max(256),
  login: z.string().max(100).optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  cookies: z.record(
    z.string().max(256),
    z.object({ value: z.string().max(8192), expires: z.number().optional() }),
  ),
  authorization: z.string().max(8192).optional(),
});
export type StoredSession = z.infer<typeof sessionSchema>;

function sessionPath(cwd: string, name: string): string {
  if (!NAME.test(name))
    throw new Error("Session names use letters, digits, dot, dash or underscore (max 64).");
  return workbenchDir(cwd, "sessions", `${name}.json`);
}

export async function loadSession(cwd: string, name: string): Promise<StoredSession> {
  const file = sessionPath(cwd, name);
  try {
    return sessionSchema.parse(await readWorkbenchFile(file));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      throw new Error(
        `No Workbench session "${name}". Start one: ezcoder-workbench session start ${name} --url ORIGIN --login ACTION`,
        { cause: error },
      );
    throw error;
  }
}

export function jarFromSession(session: StoredSession): CookieJar {
  return new CookieJar(session.cookies, session.authorization);
}

export async function saveSession(
  cwd: string,
  name: string,
  value: { origin: string; login?: string; jar: CookieJar; createdAt?: string },
): Promise<string> {
  const file = sessionPath(cwd, name);
  await privateDir(path.dirname(file));
  const now = new Date().toISOString();
  const data: StoredSession = {
    version: 1,
    origin: value.origin,
    ...(value.login && { login: value.login }),
    createdAt: value.createdAt ?? now,
    updatedAt: now,
    cookies: value.jar.cookies,
    ...(value.jar.authorization && { authorization: value.jar.authorization }),
  };
  const existing = await lstat(file).catch(() => undefined);
  if (existing && !existing.isFile()) throw new Error(`Refusing to write ${file}: not a file.`);
  await writeFile(file, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  await chmod(file, 0o600);
  return file;
}

export async function listSessions(cwd: string) {
  const dir = workbenchDir(cwd, "sessions");
  const names = await readdir(dir).catch(() => [] as string[]);
  const sessions = [];
  for (const file of names.sort()) {
    if (!file.endsWith(".json")) continue;
    const name = file.slice(0, -5);
    if (!NAME.test(name)) continue;
    try {
      const s = await loadSession(cwd, name);
      sessions.push({
        name,
        origin: s.origin,
        ...(s.login && { login: s.login }),
        cookies: Object.keys(s.cookies).length,
        authorization: !!s.authorization,
        updatedAt: s.updatedAt,
      });
    } catch {
      sessions.push({ name, error: "unreadable" });
    }
  }
  return sessions;
}

export async function endSession(cwd: string, name: string): Promise<boolean> {
  const file = sessionPath(cwd, name);
  const existed = await lstat(file).then(
    () => true,
    () => false,
  );
  await rm(file, { force: true });
  return existed;
}

/** Appends one compact JSON line per call/workflow run to `.ezcoder/workbench/runs/<day>.jsonl`. */
export async function recordRun(cwd: string, record: Record<string, unknown>): Promise<void> {
  try {
    const dir = await privateDir(workbenchDir(cwd, "runs"));
    const at = new Date().toISOString();
    await appendFile(
      path.join(dir, `${at.slice(0, 10)}.jsonl`),
      `${JSON.stringify({ at, ...record })}\n`,
      { mode: 0o600 },
    );
  } catch {
    // Run records are a local convenience; never fail the verification because of them.
  }
}

/** A workflow name resolves to `.ezcoder/workbench/workflows/<name>.json`; paths are used as-is. */
export function workflowPath(cwd: string, nameOrFile: string): string {
  if (nameOrFile.endsWith(".json") || nameOrFile.includes("/") || nameOrFile.includes("\\"))
    return path.resolve(cwd, nameOrFile);
  if (!NAME.test(nameOrFile)) throw new Error(`Bad workflow name: ${nameOrFile}`);
  return workbenchDir(cwd, "workflows", `${nameOrFile}.json`);
}
