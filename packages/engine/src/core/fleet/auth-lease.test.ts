// Lease renewal: only the logins share-auth named, and never to a node that predates leases.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AuthStorage } from "@prestyj/core";
import { renewNodeLease } from "./auth-lease.js";
import { startTestNode, TEST_TOKEN, type TestNode } from "./__fixtures__/test-node.js";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function setup(): Promise<{ node: TestNode; authFile: string; authStorage: AuthStorage }> {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ez-lease-")));
  cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
  const node = await startTestNode(path.join(root, "node-data"));
  cleanups.push(() => node.close());
  const authFile = path.join(root, "auth.json");
  const oauth = { accessToken: "a", refreshToken: "secret-refresh", expiresAt: 1 };
  fs.writeFileSync(
    authFile,
    JSON.stringify({
      anthropic: oauth,
      openai: oauth,
      glm: { accessToken: "sk", refreshToken: "", expiresAt: 9e15 },
    }),
  );
  const authStorage = {
    resolveCredentials: vi.fn(async (key: string) => ({
      accessToken: `fresh-${key}`,
      refreshToken: "rotated",
      expiresAt: Date.now() + 3_600_000,
    })),
  } as unknown as AuthStorage;
  return { node, authFile, authStorage };
}

const entry = (node: TestNode, sharedAuth: boolean | string[]) => ({
  name: "my-pc",
  url: node.url,
  token: TEST_TOKEN,
  sharedAuth,
});

const sent = (node: TestNode) =>
  node.authPosts.map((p) => Object.keys((p as { credentials: object }).credentials));

describe("renewNodeLease", () => {
  it("renews only the logins share-auth named (--only)", async () => {
    const { node, authFile, authStorage } = await setup();
    const r = await renewNodeLease(entry(node, ["anthropic"]), { authFile, authStorage });
    expect(r.renewed).toEqual(["anthropic"]);
    expect(sent(node)).toEqual([["anthropic"]]);
    expect(JSON.stringify(node.authPosts)).not.toContain("secret-refresh");
  });

  it("an old `sharedAuth: true` entry renews every subscription login (never API keys)", async () => {
    const { node, authFile, authStorage } = await setup();
    await renewNodeLease(entry(node, true), { authFile, authStorage });
    expect(sent(node)).toEqual([["anthropic", "openai"]]);
  });

  it("skips a node that predates leases, quietly", async () => {
    const { node, authFile, authStorage } = await setup();
    node.info.features = ["doctor"];
    expect(await renewNodeLease(entry(node, true), { authFile, authStorage })).toEqual({
      renewed: [],
    });
    expect(node.authPosts).toEqual([]);
    expect(authStorage.resolveCredentials).not.toHaveBeenCalled();
  });
});

describe("shareableCredentials", () => {
  it("never shares the Antigravity login, the old Google sign-ins or local endpoint keys", async () => {
    const { shareableCredentials, buildShareCredentials } = await import("./auth-lease.js");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ez-share-"));
    const file = path.join(dir, "auth.json");
    fs.writeFileSync(
      file,
      JSON.stringify({
        antigravity: { via: "agy" },
        "gemini-antigravity": { accessToken: "g", refreshToken: "r", expiresAt: 9e15 },
        gemini: { accessToken: "c", refreshToken: "r", expiresAt: 9e15 },
        "local:ollama": { accessToken: "x" },
        openai: { accessToken: "k", refreshToken: "", expiresAt: 1 },
      }),
    );
    expect(Object.keys(shareableCredentials(file))).toEqual(["openai"]);
    expect((await buildShareCredentials({ authFile: file })).providers).toEqual(["openai"]);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
