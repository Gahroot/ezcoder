import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adoptWorkbench } from "./adopt.js";
import { workbenchDoctor } from "./app-actions.js";
import { clearAppCatalogCache, fetchAppCatalog } from "./client.js";

const KEY = "a".repeat(40);
let cwd: string;

beforeEach(async () => {
  vi.stubEnv("EZ_WORKBENCH_SANDBOX_KEY", KEY);
  vi.stubEnv("NODE_ENV", "test");
  clearAppCatalogCache();
  cwd = await fs.mkdtemp(path.join(os.tmpdir(), "ez-wb-adopt-"));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(cwd, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const rel = (file: string) => path.relative(cwd, file).split(path.sep).join("/");
const write = async (file: string, text: string) => {
  await fs.mkdir(path.dirname(path.join(cwd, file)), { recursive: true });
  await fs.writeFile(path.join(cwd, file), text);
};

describe("adopt (TypeScript projects)", () => {
  const expected = {
    next: [
      "src/lib/ez-workbench/runtime.ts",
      "src/lib/ez-workbench/actions.ts",
      "src/app/.well-known/ez-workbench/[[...path]]/route.ts",
      "src/lib/ez-workbench/next.ts",
    ],
    express: [
      "src/ez-workbench/runtime.ts",
      "src/ez-workbench/actions.ts",
      "src/ez-workbench/node.ts",
    ],
    fastify: [
      "src/ez-workbench/runtime.ts",
      "src/ez-workbench/actions.ts",
      "src/ez-workbench/fastify.ts",
    ],
    hono: [
      "src/ez-workbench/runtime.ts",
      "src/ez-workbench/actions.ts",
      "src/ez-workbench/hono.ts",
    ],
    node: [
      "src/ez-workbench/runtime.ts",
      "src/ez-workbench/actions.ts",
      "src/ez-workbench/node.ts",
    ],
  } as const;
  const deps = {
    next: "next",
    express: "express",
    fastify: "fastify",
    hono: "hono",
    node: undefined,
  };

  for (const framework of Object.keys(expected) as Array<keyof typeof expected>) {
    it(`detects and adopts ${framework} without overwriting (+ dry-run)`, async () => {
      const dep = deps[framework];
      await write(
        "package.json",
        JSON.stringify({
          name: "demo",
          ...(dep && { dependencies: { [dep]: "1.0.0" } }),
          scripts: { dev: framework === "node" ? "node server.js" : "x" },
        }),
      );
      await write("tsconfig.json", "{}");
      await fs.mkdir(path.join(cwd, framework === "next" ? "src/app" : "src"), { recursive: true });
      if (framework === "node") await write("server.js", "");
      await write(".gitignore", "node_modules");
      const files = expected[framework];

      const dry = await adoptWorkbench({ cwd, dryRun: true });
      expect(dry).toMatchObject({ framework, language: "ts" });
      expect(dry.files.map((f) => f.status)).toEqual(files.map(() => "would-create"));
      expect(await fs.readFile(path.join(cwd, ".gitignore"), "utf8")).toBe("node_modules");

      await write(files[1], "// mine");
      const result = await adoptWorkbench({ cwd });
      expect(result.files.map((f) => [rel(f.path), f.status])).toEqual(
        files.map((file, i) => [file, i === 1 ? "exists" : "created"]),
      );
      expect(await fs.readFile(path.join(cwd, files[1]), "utf8")).toBe("// mine");
      const glue = await fs.readFile(path.join(cwd, files[2]), "utf8");
      expect(glue).toMatch(
        framework === "next"
          ? /from "\.\.\/\.\.\/\.\.\/\.\.\/lib\/ez-workbench\/actions"/
          : /from "\.\/actions\.js"/,
      );
      const ignore = await fs.readFile(path.join(cwd, ".gitignore"), "utf8");
      expect(ignore).toContain(".ezcoder/workbench/sessions/");
      expect(ignore).toContain(".ezcoder/workbench/runs/");
      const again = await adoptWorkbench({ cwd });
      expect(again.files.every((f) => f.status === "exists")).toBe(true);
      expect(again.gitignore.added).toEqual([]);
    });
  }

  it("writes framework session hints and mount advice for middleware auth", async () => {
    await write(
      "package.json",
      JSON.stringify({ name: "shop", dependencies: { express: "4", typescript: "5" } }),
    );
    const result = await adoptWorkbench({ cwd });
    const actions = await fs.readFile(path.join(cwd, "ez-workbench/actions.ts"), "utf8");
    expect(actions).toContain('app: "shop"');
    expect(actions).toContain("EXISTING service/server functions");
    expect(actions).toContain('import { expressRequest, expressLogin } from "./node.js"');
    expect(actions).toContain("expressLogin(ctx.native, user)");
    expect(result.next.join("\n")).toMatch(/AFTER the session and auth middleware.*BEFORE CSRF/s);
    expect(result.next.join("\n")).not.toContain("before body parsers");
    expect(result.next.join("\n")).toContain("extract it unchanged into a service function");
    expect((await workbenchDoctor({ cwd })).checks[0]).toMatchObject({
      check: "adapter",
      status: "pass",
    });
  });

  it("warns about Next auth middleware/proxy matchers that would intercept Workbench", async () => {
    await write("package.json", JSON.stringify({ dependencies: { next: "15" } }));
    await write("tsconfig.json", "{}");
    await write("app/page.tsx", "");
    await write(
      "middleware.ts",
      "export const config = { matcher: ['/((?!api|_next/static|_next/image|.*\\\\.png$).*)'] };",
    );
    const result = await adoptWorkbench({ cwd });
    expect(result.warnings).toEqual([expect.stringContaining("middleware.ts may intercept")]);
    expect(result.next.join("\n")).toContain("runServerAction");
    const actions = await fs.readFile(path.join(cwd, "lib/ez-workbench/actions.ts"), "utf8");
    expect(actions).toContain('runServerAction from "./next"');
    await write("middleware.ts", "matcher: ['/((?!\\\\.well-known/ez-workbench).*)']");
    expect((await adoptWorkbench({ cwd, dryRun: true })).warnings).toEqual([]);
  });

  it("asks for a framework when none is detected", async () => {
    await expect(adoptWorkbench({ cwd })).rejects.toThrow(/--framework/);
  });
});

/** Start the generated glue under a plain `node` process and return its origin. */
async function startPlainNode(script: string, esm: boolean) {
  const child = spawn(process.execPath, [...(esm ? ["--input-type=module"] : []), "-e", script], {
    cwd,
    env: { ...process.env, EZ_WORKBENCH_SANDBOX_KEY: KEY, NODE_ENV: "development" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
  const origin = await new Promise<string>((resolve, reject) => {
    child.stdout.on("data", (chunk: Buffer) => {
      const match = /PORT (\d+)/.exec(chunk.toString());
      if (match) resolve(`http://127.0.0.1:${match[1]}`);
    });
    child.on("exit", (code) => reject(new Error(`node exited ${code}: ${stderr}`)));
  });
  // Wait for the process to be gone: on Windows its open handles keep the temp folder busy.
  const stop = () =>
    new Promise<void>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) return resolve();
      child.once("close", () => resolve());
      child.kill();
    });
  return { origin, stop };
}

describe("adopt (plain JavaScript projects)", () => {
  it("writes CommonJS that plain node can require and serve", async () => {
    await write("package.json", JSON.stringify({ name: "todos", dependencies: { express: "4" } }));
    const result = await adoptWorkbench({ cwd });
    expect(result).toMatchObject({ language: "js", moduleFormat: "cjs" });
    expect(result.files.map((f) => rel(f.path))).toEqual([
      "ez-workbench/runtime.js",
      "ez-workbench/actions.js",
      "ez-workbench/node.js",
    ]);
    expect(result.next.join("\n")).toContain('require("./ez-workbench/node.js")');
    const actions = await fs.readFile(path.join(cwd, "ez-workbench/actions.js"), "utf8");
    expect(actions).toContain("Generated by ezcoder-workbench adopt");
    expect(actions).toContain("EXISTING service/server functions");
    expect(actions).not.toMatch(/:\s*\{\s*userId: string\s*\}/);
    const server = await startPlainNode(
      `const http = require("node:http");
       const { workbenchMiddleware } = require("./ez-workbench/node.js");
       const s = http.createServer((req, res) => workbenchMiddleware(req, res, () => res.end("app")));
       s.listen(0, "127.0.0.1", () => console.log("PORT " + s.address().port));`,
      false,
    );
    try {
      const catalog = await fetchAppCatalog(server.origin);
      expect(catalog.actions.map((a) => a.name)).toContain("session.whoami");
    } finally {
      await server.stop();
    }
  });

  it("writes ESM for type: module projects", async () => {
    await write("package.json", JSON.stringify({ type: "module", dependencies: { hono: "4" } }));
    await write("src/index.js", "");
    const result = await adoptWorkbench({ cwd });
    expect(result).toMatchObject({ framework: "hono", language: "js", moduleFormat: "esm" });
    const glue = await fs.readFile(path.join(cwd, "src/ez-workbench/hono.js"), "utf8");
    expect(glue).toContain('import { workbench } from "./actions.js"');
    const server = await startPlainNode(
      `import http from "node:http";
       import { workbenchHonoHandler } from "./src/ez-workbench/hono.js";
       const s = http.createServer(async (req, res) => {
         const r = await workbenchHonoHandler({ req: { raw: new Request("http://127.0.0.1" + req.url, { headers: req.headers }) }, get: () => undefined });
         res.statusCode = r.status; r.headers.forEach((v, k) => res.setHeader(k, v)); res.end(await r.text());
       });
       s.listen(0, "127.0.0.1", () => console.log("PORT " + s.address().port));`,
      true,
    );
    try {
      const catalog = await fetchAppCatalog(server.origin);
      expect(catalog.app).toBe(path.basename(cwd));
      expect(catalog.actions.map((a) => a.name)).toContain("example.create");
    } finally {
      await server.stop();
    }
  });
});
