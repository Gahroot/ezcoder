import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AuthStorage, getModelsForProvider, setProviderCatalog } from "@prestyj/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakeAgy } from "./__fixtures__/fake-agy.js";
import { loadAgyModels } from "./catalog.js";
import { antigravityStatus, connectAntigravity, disconnectAntigravity } from "./connect.js";
import { resetAgyLimits } from "./limits.js";

let cwd: string;
let auth: AuthStorage;

beforeEach(async () => {
  cwd = await mkdtemp(path.join(os.tmpdir(), "ez-agy-connect-"));
  auth = new AuthStorage(path.join(cwd, "auth.json"));
});

afterEach(async () => {
  setProviderCatalog("antigravity", undefined);
  resetAgyLimits();
  await rm(cwd, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const ids = () => getModelsForProvider("antigravity").map((m) => m.id);

describe("connectAntigravity", () => {
  it("asks for sign-in when agy is signed out and records nothing", async () => {
    const binary = await fakeAgy(cwd, "pro");
    await expect(connectAntigravity(auth, { cwd, binary, agentDir: cwd })).rejects.toMatchObject({
      code: "auth_required",
    });
    expect(await auth.hasProviderAuth("antigravity")).toBe(false);
    expect(ids()).toEqual(["antigravity/default"]);
  });

  it("signs in through agy, caches its model list and records the marker", async () => {
    const binary = await fakeAgy(cwd, "pro");
    await connectAntigravity(auth, { cwd, binary, signIn: true, agentDir: cwd });
    expect(await auth.hasProviderAuth("antigravity")).toBe(true);
    expect(ids()).toEqual([
      "antigravity/default",
      "antigravity/hydrogen",
      "antigravity/neon",
      "antigravity/carbon",
    ]);
    const cached = JSON.parse(await readFile(path.join(cwd, "agy-models.json"), "utf8")) as {
      config: unknown[];
    };
    expect(cached.config).toHaveLength(2);

    // A fresh start installs the cached list without talking to agy.
    setProviderCatalog("antigravity", undefined);
    expect(await loadAgyModels(cwd)).toBe(true);
    expect(ids()).toContain("antigravity/neon");

    expect(await antigravityStatus(auth, { PATH: "" })).toEqual({
      installed: false,
      connected: true,
    });
    await disconnectAntigravity(auth);
    expect(await auth.hasProviderAuth("antigravity")).toBe(false);
  });
});
