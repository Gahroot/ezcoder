import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearAppCatalogCache } from "../workbench/client.js";
import { readWorkbenchEvidence } from "../workbench/evidence.js";
import { createV2App, listen } from "../workbench/__fixtures__/v2-app.js";
import { createWorkbenchTool } from "./workbench.js";

let app: ReturnType<typeof createV2App>;
let url: string;
let cwd: string;
const context = { signal: new AbortController().signal } as never;

beforeAll(async () => {
  app = createV2App();
  url = await listen(app.server);
});
afterAll(() => new Promise<void>((resolve) => app.server.close(() => resolve())));
beforeEach(async () => {
  vi.stubEnv("EZ_WORKBENCH_SANDBOX_KEY", "t".repeat(40));
  vi.stubEnv("NODE_ENV", "test");
  clearAppCatalogCache();
  cwd = await fs.mkdtemp(path.join(os.tmpdir(), "ez-wb-tool-"));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(cwd, { recursive: true, force: true });
});

type Result = { content: Array<{ text: string }>; details?: { workbenchEvidence?: unknown } };
const json = (result: unknown) => JSON.parse((result as Result).content[0]!.text);

describe("workbench tool v2 actions", () => {
  it("allows read-only actions in plan mode and refuses changes", async () => {
    const tool = createWorkbenchTool(cwd, { current: true });
    for (const args of [
      { action: "call", name: "notes.add", url },
      { action: "workflow", name: "x", url },
      { action: "session", op: "start", name: "s", login: "auth.login", url },
      { action: "catalog", op: "sync", url },
      { action: "adopt" },
    ] as const)
      expect(await tool.execute(args, context)).toMatch(/restricted in plan mode/);
    expect(json(await tool.execute({ action: "actions", url }, context)).actions).toHaveLength(3);
    expect(
      json(await tool.execute({ action: "catalog", op: "check", url }, context)),
    ).toMatchObject({ ok: false });
    expect(json(await tool.execute({ action: "doctor", url }, context))).toHaveProperty("checks");
    const state = (await tool.execute(
      { action: "state", name: "notes.list", url, input: "{}" },
      context,
    )) as Result;
    expect(json(state)).toMatchObject({ ok: false, error: { code: "unauthorized" } });
    expect(readWorkbenchEvidence(state.details?.workbenchEvidence)).toMatchObject([
      { proof: "failed" },
    ]);
  });

  it("records direct proof for calls and workflows, never ui-journey", async () => {
    const tool = createWorkbenchTool(cwd, { current: false });
    await tool.execute(
      {
        action: "session",
        op: "start",
        name: "t",
        login: "auth.login",
        url,
        input: '{"user":"tool","password":"secret"}',
      },
      context,
    );
    const call = (await tool.execute(
      {
        action: "call",
        name: "notes.add",
        url,
        session: "t",
        input: '{"text":"tool"}',
        expect: ["/id exists"],
      },
      context,
    )) as Result;
    // Its expectation passed, so that is the proof: the output is left out (fewer tokens).
    expect(json(call)).toMatchObject({ ok: true, proof: "direct", expectations: "1 passed" });
    expect(json(call)).not.toHaveProperty("output");
    expect(readWorkbenchEvidence(call.details?.workbenchEvidence)).toEqual([
      { proof: "direct", origin: url, screenshots: [], actions: ["notes.add"] },
    ]);
    const workflow = (await tool.execute(
      {
        action: "workflow",
        url,
        session: "t",
        workflow: JSON.stringify({
          steps: [{ call: "notes.list", input: {}, save: "l" }, { assert: "/l/items length== 1" }],
        }),
      },
      context,
    )) as Result;
    expect(json(workflow).summary).toMatchObject({ ok: true, journey: false });
    const evidence = readWorkbenchEvidence(workflow.details?.workbenchEvidence);
    expect(evidence.map((e) => e.proof)).toEqual(["direct"]);
  });
});
