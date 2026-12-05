import { constants } from "node:fs";
import fs from "node:fs/promises";
import { join, resolve } from "node:path";

export interface WorkbenchProject {
  frameworks: string[];
  /** Absolute app roots and unverified loopback URLs. Start hints are not permission to run. */
  suggestions: Array<{
    path: string;
    url: string;
    urlSource: "script-port" | "framework-default";
    start?: string;
  }>;
  /** Absolute path to the selected root's catalog, if present. Discovery does not read it. */
  catalog?: string;
}

const DIRECT_APPS = ["web", "frontend", "client", "server", "backend", "api"];
const APP_CONTAINERS = ["apps", "services", "packages"];
const MAX_ENTRIES_PER_CONTAINER = 48;
const MAX_APPS_PER_CONTAINER = 6;
const MAX_MANIFEST_BYTES = 64 * 1024;
const CONFIG_EXTENSIONS = ["js", "mjs", "cjs", "ts", "mts", "cts"];

// Prefer app frameworks over their underlying dev server (e.g. Astro over Vite).
const JS_FRAMEWORKS = [
  { name: "next", port: 3000, dependency: "next", config: "next.config" },
  { name: "nuxt", port: 3000, dependency: "nuxt", config: "nuxt.config" },
  { name: "astro", port: 4321, dependency: "astro", config: "astro.config" },
  { name: "sveltekit", port: 5173, dependency: "@sveltejs/kit" },
  { name: "angular", port: 4200, dependency: "@angular/cli", marker: "angular.json" },
  { name: "vite", port: 5173, dependency: "vite", config: "vite.config" },
] as const;
const NODE_COMMANDS = ["node", "tsx", "nodemon"];
const NODE_DEPS = ["express", "fastify", "koa", "@hapi/hapi", "@nestjs/core", "@hono/node-server"];

async function metadata(path: string) {
  return fs.lstat(path).catch(() => undefined);
}

async function isFile(path: string): Promise<boolean> {
  return (await metadata(path))?.isFile() ?? false;
}

async function isDirectory(path: string): Promise<boolean> {
  return (await metadata(path))?.isDirectory() ?? false;
}

/** Read only small regular manifests, even if a file grows after the metadata check. */
async function readManifest(path: string): Promise<string | undefined> {
  const entry = await metadata(path);
  if (!entry?.isFile() || entry.size > MAX_MANIFEST_BYTES) return;
  try {
    const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
    const file = await fs.open(path, flags);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > MAX_MANIFEST_BYTES) return;
      const buffer = Buffer.alloc(MAX_MANIFEST_BYTES + 1);
      let offset = 0;
      while (offset < buffer.length) {
        const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, null);
        if (bytesRead === 0) return buffer.toString("utf8", 0, offset);
        offset += bytesRead;
      }
    } finally {
      await file.close();
    }
  } catch {
    // Missing, unreadable or replaced metadata is not evidence of an app.
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

async function packageManifest(dir: string): Promise<Record<string, unknown> | undefined> {
  const text = await readManifest(join(dir, "package.json"));
  if (text === undefined) return;
  try {
    return record(JSON.parse(text.replace(/^\uFEFF/, "")));
  } catch {
    // A half-written manifest must not hide filesystem markers or siblings.
  }
}

async function packageManager(dir: string, pkg: Record<string, unknown> | undefined) {
  const declared = typeof pkg?.packageManager === "string" ? pkg.packageManager : "";
  const manager = /^(npm|pnpm|yarn|bun)@\d/.exec(declared)?.[1];
  if (manager) return manager;
  for (const [name, files] of [
    ["pnpm", ["pnpm-lock.yaml", "pnpm-workspace.yaml"]],
    ["yarn", ["yarn.lock"]],
    ["bun", ["bun.lock", "bun.lockb"]],
    ["npm", ["package-lock.json", "npm-shrinkwrap.json"]],
  ] as const) {
    for (const file of files) if (await isFile(join(dir, file))) return name;
  }
}

function devScript(pkg: Record<string, unknown> | undefined) {
  const scripts = record(pkg?.scripts);
  for (const name of ["dev", "start:dev", "start", "serve"]) {
    const script = scripts?.[name];
    if (typeof script === "string" && script.trim()) {
      // Only inspect plain words. Shell wrappers, substitutions and commands are not evaluated.
      const words = /^[\w./:@=+ \t-]+$/.test(script) ? script.trim().split(/[ \t]+/) : [];
      return { name, words };
    }
  }
}

function validPort(raw: string | undefined): number | undefined {
  if (raw === undefined || !/^\d{1,5}$/.test(raw)) return;
  const port = Number(raw);
  if (port >= 1 && port <= 65535) return port;
}

function scriptCommand(words: string[]): string | undefined {
  return words[0]?.startsWith("PORT=") ? words[1] : words[0];
}

function scriptPort(words: string[], framework: string): number | undefined {
  const command = scriptCommand(words);
  const matches =
    command === framework ||
    (framework === "nuxt" && command === "nuxi") ||
    (framework === "sveltekit" && command === "vite") ||
    (framework === "angular" && command === "ng") ||
    (framework === "node" && command !== undefined && NODE_COMMANDS.includes(command));
  if (!matches) return;
  const envPort = validPort(/^PORT=(\d+)$/.exec(words[0] ?? "")?.[1]);
  const shortFlag = framework === "next" || framework === "nuxt" || framework === "vite";
  let flagPort: number | undefined;
  for (let i = 1; i < words.length && words[i] !== "--"; i++) {
    const flag = /^(--port|-p)(?:=(.*))?$/.exec(words[i]);
    if (flag && (flag[1] === "--port" || shortFlag)) {
      flagPort = validPort(flag[2] ?? words[i + 1]);
    }
  }
  return flagPort ?? envPort;
}

async function hasNamedFile(dir: string, stem: string): Promise<boolean> {
  for (const ext of CONFIG_EXTENSIONS) if (await isFile(join(dir, `${stem}.${ext}`))) return true;
  return false;
}

async function detectFramework(
  dir: string,
  pkg: Record<string, unknown> | undefined,
  words: string[],
): Promise<{ name: string; port: number; start?: string } | undefined> {
  if ((await isDirectory(join(dir, "bin"))) && (await isFile(join(dir, "bin", "rails")))) {
    return { name: "rails", port: 3000, start: "bin/rails server" };
  }
  const gemfile = await readManifest(join(dir, "Gemfile"));
  if (gemfile && /^[ \t]*gem[ \t]*\(?[ \t]*["']rails["']/m.test(gemfile)) {
    return { name: "rails", port: 3000, start: "bundle exec rails server" };
  }

  const dependencies = [record(pkg?.dependencies), record(pkg?.devDependencies)];
  const declares = (name: string) => dependencies.some((deps) => typeof deps?.[name] === "string");
  const command = scriptCommand(words);
  for (const framework of JS_FRAMEWORKS) {
    if (
      command === framework.name ||
      declares(framework.dependency) ||
      ("config" in framework && (await hasNamedFile(dir, framework.config))) ||
      ("marker" in framework && (await isFile(join(dir, framework.marker))))
    ) {
      return framework;
    }
  }
  const nodeEntry =
    command !== undefined &&
    NODE_COMMANDS.includes(command) &&
    words.some((word) => /^(?:\.\/)?(?:src\/)?(?:app|index|main|server)\.[cm]?[jt]s$/.test(word));
  if (
    NODE_DEPS.some(declares) ||
    nodeEntry ||
    (await hasNamedFile(dir, "server")) ||
    ((await isDirectory(join(dir, "src"))) && (await hasNamedFile(join(dir, "src"), "server")))
  ) {
    return { name: "node", port: 3000 };
  }
}

async function containerChildren(container: string): Promise<string[]> {
  if (!(await isDirectory(container))) return [];
  const names: string[] = [];
  try {
    const dir = await fs.opendir(container, { bufferSize: 8 });
    try {
      for (let i = 0; i < MAX_ENTRIES_PER_CONTAINER; i++) {
        const entry = await dir.read();
        if (!entry) break;
        if (entry.isDirectory() && !entry.name.startsWith(".") && entry.name !== "node_modules") {
          names.push(entry.name);
        }
      }
    } finally {
      await dir.close();
    }
  } catch {
    // Best effort if a container is unreadable or changes during the scan.
  }
  return names
    .sort()
    .slice(0, MAX_APPS_PER_CONTAINER)
    .map((name) => join(container, name));
}

/** Static discovery only: no probes, config evaluation, shell execution or persisted state. */
export async function discoverWorkbenchProject(cwd: string): Promise<WorkbenchProject> {
  const project: WorkbenchProject = { frameworks: [], suggestions: [] };
  const root = resolve(cwd);
  if (!(await isDirectory(root))) return project;

  const catalogDir = join(root, ".ezcoder");
  const catalog = join(catalogDir, "workbench.json");
  if ((await isDirectory(catalogDir)) && (await isFile(catalog))) project.catalog = catalog;

  const roots = [root, ...DIRECT_APPS.map((name) => join(root, name))];
  for (const name of APP_CONTAINERS) roots.push(...(await containerChildren(join(root, name))));

  const rootPkg = await packageManifest(root);
  const rootManager = (await packageManager(root, rootPkg)) ?? "npm";
  for (const path of roots) {
    if (!(await isDirectory(path))) continue;
    const pkg = path === root ? rootPkg : await packageManifest(path);
    const script = devScript(pkg);
    const words = script?.words ?? [];
    const framework = await detectFramework(path, pkg, words);
    if (!framework) continue;

    const configuredPort =
      framework.name === "rails" ? undefined : scriptPort(words, framework.name);
    const port = configuredPort ?? framework.port;
    const suggestion: WorkbenchProject["suggestions"][number] = {
      path,
      url: `http://127.0.0.1:${port}`,
      urlSource: configuredPort === undefined ? "framework-default" : "script-port",
    };
    if (framework.start) {
      suggestion.start = framework.start;
    } else if (script) {
      const manager =
        path === root ? rootManager : ((await packageManager(path, pkg)) ?? rootManager);
      suggestion.start = `${manager} run ${script.name}`;
    }
    if (!project.frameworks.includes(framework.name)) project.frameworks.push(framework.name);
    project.suggestions.push(suggestion);
  }
  return project;
}
