import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GeminiAcpUpdate } from "@prestyj/protocol";
import { fakeGeminiAcp } from "../test-support/fake-gemini-acp.js";
import { connectGemini } from "./acp-client.js";
import { findAgy } from "./executable.js";

let cwd: string;
let client: ReturnType<typeof connectGemini> | undefined;
let updates: GeminiAcpUpdate[];

beforeEach(async () => {
  cwd = await mkdtemp(path.join(os.tmpdir(), "ez-antigravity-"));
  updates = [];
});

afterEach(async () => {
  client?.close();
  client = undefined;
  await rm(cwd, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const onUpdate = (update: GeminiAcpUpdate) => updates.push(update);

async function connect(scenario?: string) {
  client = connectGemini({ cwd, binary: await fakeGeminiAcp(cwd, scenario), onUpdate });
  return client;
}

function permission() {
  return vi.waitFor(
    () => {
      const requests = updates.filter((update) => update.type === "permission");
      const latest = requests.at(-1);
      if (!latest) throw new Error("Expected a permission request");
      return latest.permission;
    },
    { timeout: 5000 },
  );
}

describe("Antigravity ACP", () => {
  it("resolves the default launcher from absolute PATH entries only", async () => {
    const executable = path.join(cwd, process.platform === "win32" ? "agy.exe" : "agy");
    await writeFile(executable, "fixture", { mode: 0o700 });
    expect(findAgy({ Path: [".", "", "relative-bin"].join(path.delimiter) })).toBeUndefined();
    expect(findAgy({ Path: [".", cwd].join(path.delimiter) })).toBe(executable);
  });

  it("signs in, configures Neon and thinking, streams two turns, and relays allow and deny", async () => {
    const acp = await connect();
    await expect(acp.startSession()).rejects.toMatchObject({ code: "auth_required" });
    const config = await acp.startSession({ signIn: true });
    expect(
      config.find((option) => option.category === "model")?.options.map(({ value }) => value),
    ).toEqual(["hydrogen", "neon", "carbon"]);
    await expect(acp.setConfig("model", "argon")).rejects.toMatchObject({ code: "failed" });
    await expect(acp.setConfig("model", "neon")).resolves.toContainEqual(
      expect.objectContaining({ id: "model", currentValue: "neon" }),
    );
    await expect(acp.setConfig("effort", "high")).resolves.toContainEqual(
      expect.objectContaining({ id: "effort", currentValue: "high" }),
    );

    for (const [text, optionId, ending, status] of [
      ["allow", "yes", "allowed ✓", "completed"],
      ["deny", "no", "denied", "failed"],
    ]) {
      updates.length = 0;
      const turn = acp.prompt(text);
      const review = await permission();
      expect(review.options.map(({ kind }) => kind)).toEqual(["allow_once", "reject_once"]);
      expect(acp.answerPermission(review.id, "not-advertised")).toBe(false);
      expect(acp.answerPermission(review.id, optionId)).toBe(true);
      expect(acp.answerPermission(review.id, optionId)).toBe(false);
      await expect(turn).resolves.toEqual({ stopReason: "end_turn" });
      // The mock writes its late notification before reading the next RPC.
      await acp.setConfig("effort", "high");
      expect(
        updates.flatMap((update) => (update.type === "text" ? [update.text] : [])).join(""),
      ).toBe(`${text} (neon/high): ${ending}`);
      expect(updates).toContainEqual({ type: "thought", text: "Inspecting fixture" });
      expect(updates).toContainEqual(expect.objectContaining({ type: "tool", id: "read", status }));
      expect(updates).toContainEqual(expect.objectContaining({ type: "config" }));
      expect(updates.filter((update) => update.type === "permission")).toHaveLength(1);
      expect(updates).toContainEqual({ type: "permission_closed", id: review.id });
    }
  });

  it("only offers the models from the signed-in tier, and cancels a pending permission with the turn", async () => {
    const acp = await connect("free");
    const config = await acp.startSession({ signIn: true });
    expect(
      config.find((option) => option.category === "model")?.options.map(({ value }) => value),
    ).toEqual(["hydrogen"]);
    const turn = acp.prompt("cancel");
    const review = await permission();
    acp.cancel();
    await expect(turn).resolves.toEqual({ stopReason: "cancelled" });
    expect(updates).toContainEqual({ type: "permission_closed", id: review.id });
    expect(acp.answerPermission(review.id, "yes")).toBe(false);

    updates.length = 0;
    const next = acp.prompt("disconnect");
    const pending = await permission();
    acp.close();
    await expect(next).rejects.toMatchObject({ code: "closed" });
    expect(updates.slice(-2)).toEqual([
      { type: "permission_closed", id: pending.id },
      { type: "disconnected" },
    ]);
  });

  it("reports cancelled sign-in separately", async () => {
    const acp = await connect("login-cancelled");
    await expect(acp.startSession()).rejects.toMatchObject({ code: "auth_required" });
    await expect(acp.startSession({ signIn: true })).rejects.toMatchObject({
      code: "login_failed",
    });
  });

  it("reports an incompatible CLI, a missing CLI, and an invalid binary path", async () => {
    const acp = await connect("v2");
    await expect(acp.startSession()).rejects.toMatchObject({ code: "incompatible" });
    expect(() => connectGemini({ cwd, binary: "relative/agy", onUpdate })).toThrowError(
      expect.objectContaining({ code: "unavailable" }),
    );
    client = connectGemini({ cwd, binary: path.join(cwd, "missing-agy"), onUpdate });
    await expect(client.startSession()).rejects.toMatchObject({ code: "unavailable" });
  });

  it("stops a descendant process when the connection closes", async () => {
    const acp = await connect();
    await acp.startSession({ signIn: true });
    await acp.prompt("start child");
    const { pid, port } = JSON.parse(await readFile(path.join(cwd, "descendant.json"), "utf8")) as {
      pid: number;
      port: number;
    };
    const reachable = () =>
      new Promise<boolean>((resolve) => {
        const socket = createConnection({ host: "127.0.0.1", port });
        socket.once("connect", () => {
          socket.destroy();
          resolve(true);
        });
        socket.once("error", () => resolve(false));
      });
    try {
      expect(await reachable()).toBe(true);
      acp.close();
      await vi.waitFor(async () => expect(await reachable()).toBe(false));
    } finally {
      if (await reachable()) process.kill(pid, "SIGKILL");
    }
  });

  it("rejects the pending turn and reports an unexpected child exit", async () => {
    const acp = await connect();
    await acp.startSession({ signIn: true });
    await expect(acp.prompt("exit")).rejects.toMatchObject({ code: "closed" });
    expect(updates).toContainEqual(
      expect.objectContaining({
        type: "disconnected",
        message: expect.stringMatching(/disconnected/i),
      }),
    );
  });
});

it("loads the same ACP session only when advertised", async () => {
  const acp = await connect("no-load");
  await expect(acp.startSession({ resume: "fake-acp-session" })).rejects.toMatchObject({
    code: "incompatible",
  });
  acp.close();
  const restored = await connect("preauthorized");
  await restored.startSession({ resume: "fake-acp-session" });
  expect(restored.sessionId).toBe("fake-acp-session");
});

it("reaps a child that ignores turn cancellation", async () => {
  client = connectGemini({
    cwd,
    binary: await fakeGeminiAcp(cwd, "hung"),
    onUpdate,
    timeouts: { cancel: 25 },
  });
  await client.startSession();
  const turn = client.prompt("hung");
  client.cancel();
  await expect(turn).rejects.toMatchObject({ code: "closed" });
  expect(updates.at(-1)).toMatchObject({ type: "disconnected" });
});
