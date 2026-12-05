import { Dir } from "node:fs";
import fs from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { discoverWorkbenchProject } from "./project.js";

const empty = { frameworks: [], suggestions: [] };
const url = (port: number) => `http://127.0.0.1:${port}`;

let temp: string;
let root: string;

beforeEach(async () => {
  temp = await fs.mkdtemp(join(import.meta.dirname, ".workbench-test-"));
  root = join(temp, "project");
  await fs.mkdir(root);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(temp, { recursive: true, force: true });
});

async function put(file: string, content = "", base = root) {
  const path = join(base, file);
  await fs.mkdir(dirname(path), { recursive: true });
  await fs.writeFile(path, content);
}

async function pkg(value: unknown, dir = root) {
  await put("package.json", JSON.stringify(value), dir);
}

describe("discoverWorkbenchProject", () => {
  it("returns no guesses for empty, missing, or library-only projects", async () => {
    expect(await discoverWorkbenchProject(root)).toEqual(empty);
    expect(await discoverWorkbenchProject(join(root, "missing"))).toEqual(empty);
    await pkg({ name: "shared", scripts: { dev: "tsc --watch" }, dependencies: { react: "*" } });
    expect(await discoverWorkbenchProject(root)).toEqual(empty);
  });

  it("finds Next at the selected root and rediscovers edits without reprovisioning", async () => {
    await pkg({ dependencies: { next: "*" }, scripts: { dev: "next dev" } });
    const next = (port: number) => ({
      frameworks: ["next"],
      suggestions: [
        {
          path: root,
          url: url(port),
          urlSource: port === 4001 ? "script-port" : "framework-default",
          start: "npm run dev",
        },
      ],
    });
    expect(await discoverWorkbenchProject(root)).toEqual(next(3000));
    await pkg({ scripts: { dev: "next dev -p 4001 --hostname example.com" } });
    expect(await discoverWorkbenchProject(root)).toEqual(next(4001));
    await fs.unlink(join(root, "package.json"));
    expect(await discoverWorkbenchProject(root)).toEqual(empty);
  });

  it("finds conventional JS and Rails monorepo apps without mistaking the workspace for one", async () => {
    await put("pnpm-workspace.yaml", "packages: [apps/*, packages/*, services/*]");
    await pkg({ scripts: { dev: "turbo run dev" } });
    const web = join(root, "apps", "web");
    const demo = join(root, "packages", "demo");
    const api = join(root, "services", "api");
    await put("apps/web/vite.config.mts");
    await pkg({ scripts: { dev: "vite --host 0.0.0.0 --port=4100" } }, web);
    await pkg({ devDependencies: { astro: "*", vite: "*" }, scripts: { dev: "astro dev" } }, demo);
    await pkg({ scripts: { start: "PORT=4101 node ./src/index.js" } }, api);
    await put("backend/bin/rails");
    await put("apps/web/.ezcoder/workbench.json", "{}");
    expect(await discoverWorkbenchProject(root)).toEqual({
      frameworks: ["rails", "vite", "node", "astro"],
      suggestions: [
        {
          path: join(root, "backend"),
          url: url(3000),
          urlSource: "framework-default",
          start: "bin/rails server",
        },
        { path: web, url: url(4100), urlSource: "script-port", start: "pnpm run dev" },
        { path: api, url: url(4101), urlSource: "script-port", start: "pnpm run start" },
        { path: demo, url: url(4321), urlSource: "framework-default", start: "pnpm run dev" },
      ],
    });
  });

  it("recognizes a Rails manifest without evaluating it", async () => {
    await put("Gemfile", 'raise "do not load me"\ngem "rails", "~> 8.0"\n');
    expect(await discoverWorkbenchProject(root)).toEqual({
      frameworks: ["rails"],
      suggestions: [
        {
          path: root,
          url: url(3000),
          urlSource: "framework-default",
          start: "bundle exec rails server",
        },
      ],
    });
  });

  it("does not execute scripts or configs, read .env, or open the catalog", async () => {
    await pkg({ packageManager: "yarn@4.0.0", scripts: { dev: "node write-marker.mjs" } });
    const markerWriter = `import { writeFileSync } from "node:fs";
writeFileSync(new URL("./executed", import.meta.url), "should not exist");\n`;
    await put("write-marker.mjs", markerWriter);
    await put("vite.config.mjs", markerWriter);
    await put(".env", "PORT=9876\n");
    await put(".ezcoder/workbench.json", "not JSON on purpose");
    const open = vi.spyOn(fs, "open");
    expect(await discoverWorkbenchProject(root)).toEqual({
      frameworks: ["vite"],
      suggestions: [
        { path: root, url: url(5173), urlSource: "framework-default", start: "yarn run dev" },
      ],
      catalog: join(root, ".ezcoder", "workbench.json"),
    });
    expect(open.mock.calls.map(([path]) => path)).toEqual([join(root, "package.json")]);
    await expect(fs.lstat(join(root, "executed"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("ignores broken, wrong-shaped and oversized manifests while still using file markers", async () => {
    await put("package.json", "{broken");
    await put("vite.config.ts");
    await pkg(
      { devDependencies: { next: "*" }, padding: "x".repeat(64 * 1024) },
      join(root, "web"),
    );
    await pkg({ scripts: { dev: {} }, dependencies: { next: null } }, join(root, "server"));
    await pkg(["next"], join(root, "api"));
    expect(await discoverWorkbenchProject(root)).toEqual({
      frameworks: ["vite"],
      suggestions: [{ path: root, url: url(5173), urlSource: "framework-default" }],
    });
  });

  it.each([
    "vite --port=65536",
    "vite --port=3100=extra",
    "vite; other --port 4567",
    "vite --port=$PORT",
    "echo --port 4567",
  ])("falls back to the default for an unclear or invalid port in %s", async (dev) => {
    await pkg({ devDependencies: { vite: "*" }, scripts: { dev } });
    const result = await discoverWorkbenchProject(root);
    expect(result.suggestions).toEqual([
      { path: root, url: url(5173), urlSource: "framework-default", start: "npm run dev" },
    ]);
  });

  it("limits discovery to a bounded set of shallow app roots", async () => {
    for (let i = 0; i < 60; i++) await put(`apps/app-${i}/vite.config.js`);
    await put("apps/.hidden/next.config.js");
    await put("apps/node_modules/deep/next.config.js");
    await put("apps/group/nested/next.config.js");
    await put("misc/next.config.js");
    const read = vi.spyOn(Dir.prototype, "read");
    const result = await discoverWorkbenchProject(root);
    expect(result.frameworks).toEqual(["vite"]);
    expect(read).toHaveBeenCalledTimes(48);
    expect(result.suggestions.length).toBeGreaterThan(0);
    expect(result.suggestions.length).toBeLessThanOrEqual(6);
    expect(result.suggestions.every(({ path }) => dirname(path) === join(root, "apps"))).toBe(true);
  });

  it("does not follow linked containers, app roots, nested marker directories, or catalogs", async () => {
    const outside = join(temp, "outside");
    await put("outside-app/vite.config.js", "", outside);
    await put("outside-app/package.json", '{"dependencies":{"vite":"*"}}', outside);
    await put("rails", "", outside);
    await put("server.js", "", outside);
    await put("workbench.json", "{}", outside);
    const dirLink = process.platform === "win32" ? "junction" : "dir";
    await fs.mkdir(join(root, "apps"));
    await fs.symlink(outside, join(root, "packages"), dirLink);
    await fs.symlink(join(outside, "outside-app"), join(root, "apps", "linked"), dirLink);
    await fs.symlink(join(outside, "outside-app"), join(root, "web"), dirLink);
    await fs.symlink(outside, join(root, ".ezcoder"), dirLink);
    await fs.symlink(outside, join(root, "bin"), dirLink);
    await fs.symlink(outside, join(root, "src"), dirLink);
    // File symlinks require additional privileges on Windows; junctions above still exercise it.
    if (process.platform !== "win32") {
      await fs.symlink(join(outside, "outside-app", "package.json"), join(root, "package.json"));
    }
    expect(await discoverWorkbenchProject(root)).toEqual(empty);
    expect(await discoverWorkbenchProject(join(root, "web"))).toEqual(empty);
  });
});
