import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearAppCatalogCache } from "@prestyj/engine/internal/workbench/client.js";
import { createV2App, listen } from "@prestyj/engine/internal/workbench/__fixtures__/v2-app.js";
import { runWorkbench } from "./workbench.js";

const KEY = "c".repeat(40);
let app: ReturnType<typeof createV2App>;
let url: string;
let cwd: string;
let out: string[];

beforeAll(async () => {
  app = createV2App();
  url = await listen(app.server);
});
afterAll(() => new Promise<void>((resolve) => app.server.close(() => resolve())));
beforeEach(async () => {
  vi.stubEnv("EZ_WORKBENCH_SANDBOX_KEY", KEY);
  vi.stubEnv("NODE_ENV", "test");
  clearAppCatalogCache();
  cwd = await fs.mkdtemp(path.join(os.tmpdir(), "ez-wb-cli-"));
  vi.spyOn(process, "cwd").mockReturnValue(cwd);
  out = [];
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    out.push(String(chunk));
    return true;
  });
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  process.exitCode = undefined;
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  process.exitCode = undefined;
  await fs.rm(cwd, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function run(...args: string[]) {
  out = [];
  process.exitCode = undefined;
  await runWorkbench(args);
  const code = process.exitCode ?? 0;
  process.exitCode = undefined;
  return { code, json: out.length ? JSON.parse(out.at(-1)!) : undefined };
}

describe("ezcoder workbench v2 CLI", () => {
  it("prints help with an example of every command", async () => {
    await runWorkbench(["call", "--help"]);
    const help = out.join("");
    for (const example of [
      "workbench adopt",
      "workbench doctor --url",
      "workbench actions --url",
      "session start dev",
      "session list",
      "session end dev",
      "workbench call projects.create",
      "workbench state projects.list",
      "workflow run create-project",
      "catalog sync --url",
      "catalog check --url",
      "batch --url",
    ])
      expect(help).toContain(example);
  });

  it("maps results to exit codes and keeps sessions across invocations", async () => {
    expect((await run("actions", "--url", url)).json.actions).toHaveLength(3);
    expect((await run("call", "notes.list", "--url", url, "--input", "{}")).code).toBe(1);
    const login = await run(
      "session",
      "start",
      "cli",
      "--url",
      url,
      "--login",
      "auth.login",
      "--input",
      '{"user":"cy","password":"secret"}',
    );
    expect(login).toMatchObject({ code: 0, json: { ok: true, cookies: ["sid"] } });
    const call = await run(
      "call",
      "notes.add",
      "--url",
      url,
      "--session",
      "cli",
      "--input",
      '{"text":"from cli"}',
      "--expect",
      '/text == "from cli"',
    );
    expect(call).toMatchObject({ code: 0, json: { ok: true, proof: "direct" } });
    expect(
      (
        await run(
          "state",
          "notes.list",
          "--url",
          url,
          "--session",
          "cli",
          "--expect",
          "/items length== 1",
        )
      ).code,
    ).toBe(0);
    expect(
      (
        await run(
          "state",
          "notes.list",
          "--url",
          url,
          "--session",
          "cli",
          "--expect",
          "/items length== 5",
        )
      ).code,
    ).toBe(1);
    expect(
      (await run("state", "notes.add", "--url", url, "--session", "cli", "--input", '{"text":"x"}'))
        .json.error.code,
    ).toBe("forbidden");
    expect((await run("session", "list")).json.sessions).toMatchObject([{ name: "cli" }]);
    expect((await run("session", "end", "cli")).code).toBe(0);
    expect((await run("session", "end", "cli")).code).toBe(1);
  });

  it("fails workflow --require-journey when no browser part proved a journey", async () => {
    await run(
      "session",
      "start",
      "w",
      "--url",
      url,
      "--login",
      "auth.login",
      "--input",
      '{"user":"wf","password":"secret"}',
    );
    const dir = path.join(cwd, ".ezcoder/workbench/workflows");
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(
      path.join(dir, "add.json"),
      JSON.stringify({
        steps: [
          { call: "notes.add", input: { text: "${seed.text}" }, save: "n" },
          { assert: '/n/text == "seeded"' },
        ],
      }),
    );
    const args = [
      "workflow",
      "run",
      "add",
      "--url",
      url,
      "--session",
      "w",
      "--vars",
      '{"seed":{"text":"seeded"}}',
    ];
    expect(await run(...args)).toMatchObject({
      code: 0,
      json: { ok: true, summary: { journey: false } },
    });
    expect(await run(...args, "--require-journey")).toMatchObject({ code: 1, json: { ok: true } });
  });

  it("reports catalog drift with exit 1 and adopts with --dry-run", async () => {
    expect((await run("catalog", "check", "--url", url)).code).toBe(1);
    expect((await run("catalog", "sync", "--url", url)).code).toBe(0);
    expect((await run("catalog", "check", "--url", url)).code).toBe(0);
    expect((await run("doctor", "--url", url)).json.checks[0]).toMatchObject({ check: "adapter" });
    const adopt = await run("adopt", "--framework", "hono", "--lang", "js", "--dry-run");
    expect(adopt.json).toMatchObject({ language: "js" });
    expect(adopt.json.files.map((f: { status: string }) => f.status)).toEqual([
      "would-create",
      "would-create",
      "would-create",
    ]);
  });

  it("rejects bad usage", async () => {
    await expect(run("call", "notes.list")).rejects.toThrow(/--url/);
    await expect(run("call", "--url", url)).rejects.toThrow(/Usage/);
    await expect(run("call", "x", "--url", url, "--input", "{bad")).rejects.toThrow(/JSON/);
    await expect(run("adopt", "--framework", "rails")).rejects.toThrow(/Usage/);
    await expect(run("adopt", "--lang", "py")).rejects.toThrow(/Usage/);
    await expect(run("catalog", "diff", "--url", url)).rejects.toThrow(/Usage/);
    await expect(run("call", "x", "--url", url, "--expect", "nope")).rejects.toThrow(/expectation/);
  });
});
