import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  AuthStorage,
  GEMINI_ANTIGRAVITY_KEY,
  GEMINI_API_KEY,
  GEMINI_API_KEY_BASE_URL,
  GeminiModelNeedsApiKeyError,
  LeaseExpiredError,
  MOONSHOT_OAUTH_KEY,
  NotLoggedInError,
  XAI_OAUTH_KEY,
  XIAOMI_CREDITS_KEY,
  dualAuthProvider,
  providerStorageKeys,
  readStoredBaseUrlSync,
} from "./auth-storage.js";

const refreshOpenAIToken = vi.hoisted(() => vi.fn());
vi.mock("./oauth/openai.js", () => ({ refreshOpenAIToken }));
const refreshGeminiToken = vi.hoisted(() => vi.fn());
vi.mock("./oauth/gemini.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  refreshGeminiToken,
}));
const refreshAntigravityToken = vi.hoisted(() => vi.fn());
const discoverAntigravityAccount = vi.hoisted(() => vi.fn());
vi.mock("./oauth/antigravity.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  refreshAntigravityToken,
  discoverAntigravityAccount,
}));
const refreshKimiToken = vi.hoisted(() => vi.fn());
vi.mock("./oauth/kimi.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  refreshKimiToken,
}));

async function tempAuthFile(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ezcoder-core-auth-storage-test-"));
  return path.join(dir, "auth.json");
}

const tmpFiles: string[] = [];

afterEach(async () => {
  refreshOpenAIToken.mockReset();
  refreshAntigravityToken.mockReset();
  discoverAntigravityAccount.mockReset();
  while (tmpFiles.length > 0) {
    const f = tmpFiles.pop()!;
    await fs.rm(path.dirname(f), { recursive: true, force: true }).catch(() => {});
  }
});

async function makeStorage(): Promise<AuthStorage> {
  const filePath = await tempAuthFile();
  tmpFiles.push(filePath);
  return new AuthStorage(filePath);
}

function oauthCreds(accessToken: string, refreshToken = `${accessToken}-refresh`) {
  return {
    accessToken,
    refreshToken,
    expiresAt: Date.now() + 1_000_000,
  };
}

describe("AuthStorage — shared-file concurrency", () => {
  it("preserves provider logins written by stale storage instances", async () => {
    const filePath = await tempAuthFile();
    tmpFiles.push(filePath);
    const firstSession = new AuthStorage(filePath);
    const secondSession = new AuthStorage(filePath);
    await Promise.all([firstSession.load(), secondSession.load()]);

    await firstSession.setCredentials("anthropic", oauthCreds("anthropic-token"));
    await secondSession.setCredentials("openai", oauthCreds("openai-token"));

    const reloaded = new AuthStorage(filePath);
    expect(await reloaded.listProviders()).toEqual(["anthropic", "openai"]);
  });

  it("deletes only the requested provider from the latest snapshot", async () => {
    const filePath = await tempAuthFile();
    tmpFiles.push(filePath);
    const staleSession = new AuthStorage(filePath);
    await staleSession.setCredentials("anthropic", oauthCreds("anthropic-token"));
    await staleSession.setCredentials("openai", oauthCreds("openai-token"));

    const otherSession = new AuthStorage(filePath);
    await otherSession.setCredentials("gemini", oauthCreds("gemini-token"));
    await staleSession.clearCredentials("anthropic");

    const reloaded = new AuthStorage(filePath);
    expect(await reloaded.listProviders()).toEqual(["openai"]);
  });

  it("uses a concurrent re-login instead of refreshing and deleting the rejected old token", async () => {
    const filePath = await tempAuthFile();
    tmpFiles.push(filePath);
    const runningSession = new AuthStorage(filePath);
    await runningSession.setCredentials("openai", oauthCreds("old-token", "revoked-refresh"));

    const loginSession = new AuthStorage(filePath);
    await loginSession.setCredentials("openai", oauthCreds("new-token", "new-refresh"));

    const resolved = await runningSession.resolveCredentials("openai", { forceRefresh: true });
    expect(resolved.accessToken).toBe("new-token");
    expect(refreshOpenAIToken).not.toHaveBeenCalled();
    expect((await new AuthStorage(filePath).getCredentials("openai"))?.accessToken).toBe(
      "new-token",
    );
  });

  it("recovers a re-login after this session already removed its expired credential", async () => {
    const filePath = await tempAuthFile();
    tmpFiles.push(filePath);
    const runningSession = new AuthStorage(filePath);
    await runningSession.setCredentials("anthropic", oauthCreds("expired-token"));
    await runningSession.clearCredentials("anthropic");

    const loginSession = new AuthStorage(filePath);
    await loginSession.setCredentials("anthropic", oauthCreds("relogged-token"));

    expect((await runningSession.resolveCredentials("anthropic")).accessToken).toBe(
      "relogged-token",
    );
  });

  it("sees a credential another writer added, without waiting for a restart", async () => {
    const filePath = await tempAuthFile();
    tmpFiles.push(filePath);
    const daemon = new AuthStorage(filePath);
    // The daemon answers "what is connected?" from a cached snapshot. Prime it
    // while logged out — the state a user is in right before connecting.
    expect(await daemon.hasProviderAuth("xai")).toBe(false);

    // The desktop app writes API keys and disconnects NATIVELY (they must work
    // with no daemon running), so the daemon never sees the mutation go by. A
    // load-once cache left it listing stale models until the app restarted.
    await new AuthStorage(filePath).setCredentials("xai", oauthCreds("key"));
    expect(await daemon.hasProviderAuth("xai")).toBe(true);
    expect(await daemon.listProviders()).toContain("xai");

    // And the reverse: a disconnect elsewhere must stop reporting it connected.
    await new AuthStorage(filePath).clearCredentials("xai");
    expect(await daemon.hasProviderAuth("xai")).toBe(false);
  });

  it("serves a sibling process's rotated token instead of a stale cached one", async () => {
    const filePath = await tempAuthFile();
    tmpFiles.push(filePath);
    // A long-lived process (the desktop sidecar runs for days) caches the
    // credential it resolved at startup.
    const sidecar = new AuthStorage(filePath);
    await sidecar.setCredentials("openai", oauthCreds("token-a"));
    expect((await sidecar.resolveCredentials("openai")).accessToken).toBe("token-a");

    // Any sibling (another window, a CLI session) refreshing the grant
    // invalidates token-a server-side. Serving it from cache is what surfaced
    // as a random mid-session authentication_error.
    await new AuthStorage(filePath).setCredentials("openai", oauthCreds("token-b"));

    expect((await sidecar.resolveCredentials("openai")).accessToken).toBe("token-b");
    expect(refreshOpenAIToken).not.toHaveBeenCalled();
  });

  it("detects a rotated token when replacement size and mtime match the cached file", async () => {
    const sidecar = await makeStorage();
    const timestamp = new Date("2026-01-01T00:00:00Z");
    await sidecar.setCredentials("openai", oauthCreds("token-a"));
    await fs.utimes(sidecar.path, timestamp, timestamp);
    await sidecar.load();
    const before = await fs.stat(sidecar.path);
    expect((await sidecar.resolveCredentials("openai")).accessToken).toBe("token-a");

    await new AuthStorage(sidecar.path).setCredentials("openai", oauthCreds("token-b"));
    await fs.utimes(sidecar.path, timestamp, timestamp);
    const after = await fs.stat(sidecar.path);
    expect(after.size).toBe(before.size);
    expect(after.mtimeMs).toBe(before.mtimeMs);
    expect(after.ino).not.toBe(before.ino);

    expect((await sidecar.resolveCredentials("openai")).accessToken).toBe("token-b");
    expect(refreshOpenAIToken).not.toHaveBeenCalled();
  });

  it("adopts a sibling's token on 401 instead of minting one that revokes theirs", async () => {
    const filePath = await tempAuthFile();
    tmpFiles.push(filePath);
    const sessionA = new AuthStorage(filePath);
    await sessionA.setCredentials("openai", oauthCreds("token-a"));
    await sessionA.resolveCredentials("openai");

    // Sibling rotates the grant; sessionA's in-flight request 401s as a result.
    await new AuthStorage(filePath).setCredentials("openai", oauthCreds("token-b"));

    const recovered = await sessionA.resolveCredentials("openai", {
      forceRefresh: true,
      rejectedToken: "token-a",
    });

    // Refreshing here would mint token-c and revoke token-b — breaking the
    // sibling and starting a mutual-revocation cascade across processes.
    expect(recovered.accessToken).toBe("token-b");
    expect(refreshOpenAIToken).not.toHaveBeenCalled();
  });

  it("still refreshes when the rejected token is the one on disk", async () => {
    const filePath = await tempAuthFile();
    tmpFiles.push(filePath);
    const session = new AuthStorage(filePath);
    await session.setCredentials("openai", oauthCreds("token-a"));
    refreshOpenAIToken.mockResolvedValue({
      accessToken: "token-fresh",
      refreshToken: "refresh-fresh",
      expiresAt: Date.now() + 1_000_000,
    });

    // Nobody else rotated it, so this credential is genuinely dead and a real
    // refresh is the only recovery.
    const refreshed = await session.resolveCredentials("openai", {
      forceRefresh: true,
      rejectedToken: "token-a",
    });

    expect(refreshed.accessToken).toBe("token-fresh");
    expect(refreshOpenAIToken).toHaveBeenCalledTimes(1);
  });

  it("keeps a sibling's newer login when its own refresh is rejected mid-request", async () => {
    const filePath = await tempAuthFile();
    tmpFiles.push(filePath);
    const session = new AuthStorage(filePath);
    await session.setCredentials("openai", oauthCreds("token-a"));
    await session.setCredentials("anthropic", oauthCreds("anthropic-token"));

    // While this refresh is in flight, a sibling (which broke the file lock)
    // refreshes the same grant and saves token-b; ours is then rejected as reused.
    refreshOpenAIToken.mockImplementation(async () => {
      const disk = JSON.parse(await fs.readFile(filePath, "utf-8"));
      disk.openai = oauthCreds("token-b");
      await fs.writeFile(filePath, JSON.stringify(disk));
      throw new Error("OpenAI token refresh failed (400): invalid_grant");
    });

    const recovered = await session.resolveCredentials("openai", { forceRefresh: true });

    // Deleting from the pre-request snapshot used to wipe token-b from disk and
    // sign every window out ("Not logged in"), forcing a manual re-login.
    expect(recovered.accessToken).toBe("token-b");
    const onDisk = JSON.parse(await fs.readFile(filePath, "utf-8"));
    expect(onDisk.openai.accessToken).toBe("token-b");
    expect(onDisk.anthropic.accessToken).toBe("anthropic-token");
  });

  it("still signs out when the rejected refresh token is the one on disk", async () => {
    const filePath = await tempAuthFile();
    tmpFiles.push(filePath);
    const session = new AuthStorage(filePath);
    await session.setCredentials("openai", oauthCreds("token-a"));
    await session.setCredentials("anthropic", oauthCreds("anthropic-token"));
    refreshOpenAIToken.mockRejectedValue(
      new Error("OpenAI token refresh failed (400): invalid_grant"),
    );

    await expect(session.resolveCredentials("openai", { forceRefresh: true })).rejects.toThrow(
      NotLoggedInError,
    );
    const onDisk = JSON.parse(await fs.readFile(filePath, "utf-8"));
    expect(onDisk.openai).toBeUndefined();
    expect(onDisk.anthropic.accessToken).toBe("anthropic-token");
  });
});

describe("AuthStorage — proactive refresh threshold (kimi-code parity)", () => {
  // A short-lived token (15-min lifetime, like Kimi) must refresh at its
  // halfway point, not 60s before expiry. Ported from MoonshotAI/kimi-code's
  // defaultRefreshThreshold = max(300s, expiresIn * 0.5).
  it("refreshes a 15-min token once it is within the lifetime-scaled threshold", async () => {
    const storage = await makeStorage();
    // 6 min left on a 15-min token → inside the 7.5-min threshold → refresh.
    await storage.setCredentials("openai", {
      ...oauthCreds("live-15m"),
      expiresAt: Date.now() + 6 * 60_000,
      expiresIn: 15 * 60,
    });
    refreshOpenAIToken.mockResolvedValue({
      ...oauthCreds("refreshed-15m"),
      expiresAt: Date.now() + 15 * 60_000,
      expiresIn: 15 * 60,
    });

    const resolved = await storage.resolveCredentials("openai");
    expect(refreshOpenAIToken).toHaveBeenCalledOnce();
    expect(resolved.accessToken).toBe("refreshed-15m");
  });

  it("does not refresh a 15-min token still outside the threshold", async () => {
    const storage = await makeStorage();
    // 9 min left on a 15-min token → outside the 7.5-min threshold → keep.
    await storage.setCredentials("openai", {
      ...oauthCreds("live-9m"),
      expiresAt: Date.now() + 9 * 60_000,
      expiresIn: 15 * 60,
    });

    const resolved = await storage.resolveCredentials("openai");
    expect(refreshOpenAIToken).not.toHaveBeenCalled();
    expect(resolved.accessToken).toBe("live-9m");
  });

  it("falls back to the 5-min floor when lifetime is unknown", async () => {
    const storage = await makeStorage();
    // No expiresIn (legacy credential): threshold floors at 300s. 4 min left
    // → inside the floor → refresh.
    await storage.setCredentials("openai", {
      ...oauthCreds("legacy-live"),
      expiresAt: Date.now() + 4 * 60_000,
    });
    refreshOpenAIToken.mockResolvedValue({
      ...oauthCreds("legacy-refreshed"),
      expiresAt: Date.now() + 60 * 60_000,
    });

    const resolved = await storage.resolveCredentials("openai");
    expect(refreshOpenAIToken).toHaveBeenCalledOnce();
    expect(resolved.accessToken).toBe("legacy-refreshed");
  });
});

describe("AuthStorage — Xiaomi dual credential (Token Plan vs. API Credits)", () => {
  it("hasProviderAuth is satisfied by either the Token Plan or the Credits key", async () => {
    const storage = await makeStorage();
    expect(await storage.hasProviderAuth("xiaomi")).toBe(false);

    await storage.setCredentials("xiaomi", {
      accessToken: "tp-key",
      refreshToken: "",
      expiresAt: Date.now() + 1_000_000,
      baseUrl: "https://token-plan-sgp.xiaomimimo.com/v1",
    });
    expect(await storage.hasProviderAuth("xiaomi")).toBe(true);

    const credsOnly = await makeStorage();
    await credsOnly.setCredentials(XIAOMI_CREDITS_KEY, {
      accessToken: "credits-key",
      refreshToken: "",
      expiresAt: Date.now() + 1_000_000,
      baseUrl: "https://api.xiaomimimo.com/v1",
    });
    expect(await credsOnly.hasProviderAuth("xiaomi")).toBe(true);
  });

  it("resolveCredentials with explicit storageKeys reads the first match directly, bypassing the provider id", async () => {
    const storage = await makeStorage();
    await storage.setCredentials(XIAOMI_CREDITS_KEY, {
      accessToken: "credits-key",
      refreshToken: "",
      expiresAt: Date.now() + 1_000_000,
      baseUrl: "https://api.xiaomimimo.com/v1",
    });

    // No plain "xiaomi" credential exists — a storageKeys-less resolve fails...
    await expect(storage.resolveCredentials("xiaomi")).rejects.toThrow(NotLoggedInError);

    // ...but resolving with the ordered storage keys succeeds and returns the
    // Credits credential untouched (no refresh attempted — static API key).
    const creds = await storage.resolveCredentials("xiaomi", {
      storageKeys: [XIAOMI_CREDITS_KEY],
    });
    expect(creds.accessToken).toBe("credits-key");
    expect(creds.baseUrl).toBe("https://api.xiaomimimo.com/v1");
  });

  it("refreshes an expired OAuth credential reached through storageKeys (Kimi K2.8 Preview)", async () => {
    const storage = await makeStorage();
    await storage.setCredentials(MOONSHOT_OAUTH_KEY, {
      accessToken: "stale",
      refreshToken: "kimi-refresh",
      expiresAt: Date.now() - 1_000,
      baseUrl: "https://api.kimi.com/coding/v1",
    });
    refreshKimiToken.mockResolvedValueOnce({
      accessToken: "fresh",
      refreshToken: "kimi-refresh-2",
      expiresAt: Date.now() + 1_000_000,
      baseUrl: "https://api.kimi.com/coding/v1",
    });

    const creds = await storage.resolveCredentials("moonshot", {
      storageKeys: [MOONSHOT_OAUTH_KEY],
    });

    expect(refreshKimiToken).toHaveBeenCalledTimes(1);
    expect(creds.accessToken).toBe("fresh");
  });

  it("ignores legacy Gemini OAuth and pins the AI Studio key to the public endpoint", async () => {
    const storage = await makeStorage();
    const legacy = oauthCreds("oauth-token");
    const staleKeys = [GEMINI_API_KEY, "gemini"];
    await storage.setCredentials("gemini", legacy);
    expect(providerStorageKeys("gemini")).toEqual([GEMINI_ANTIGRAVITY_KEY, GEMINI_API_KEY]);
    expect(await storage.hasProviderAuth("gemini")).toBe(false);
    expect(await storage.listProviders()).not.toContain("gemini");
    expect(storage.getStoredBaseUrl("gemini")).toBeUndefined();
    await expect(storage.resolveCredentials("gemini")).rejects.toBeInstanceOf(NotLoggedInError);
    await expect(
      storage.resolveCredentials("gemini", { storageKeys: staleKeys, forceRefresh: true }),
    ).rejects.toBeInstanceOf(NotLoggedInError);
    expect(refreshGeminiToken).not.toHaveBeenCalled();

    await storage.setCredentials(GEMINI_API_KEY, {
      ...oauthCreds("aistudio-key", ""),
      baseUrl: "https://example.test",
    });
    expect(await storage.hasProviderAuth("gemini")).toBe(true);
    expect(await storage.listProviders()).toEqual(["gemini"]);
    expect(storage.getStoredBaseUrl("gemini")).toBe(GEMINI_API_KEY_BASE_URL);
    for (const options of [undefined, { storageKeys: staleKeys }, { storageKeys: ["gemini"] }]) {
      await expect(storage.resolveCredentials("gemini", options)).resolves.toMatchObject({
        accessToken: "aistudio-key",
        baseUrl: GEMINI_API_KEY_BASE_URL,
      });
    }
    await storage.clearAll();
    expect(await storage.hasProviderAuth("gemini")).toBe(false);
    expect(await storage.getCredentials("gemini")).toEqual(legacy);
    expect(await storage.getCredentials(GEMINI_API_KEY)).toBeUndefined();
  });

  it("resolveCredentials prefers the first storageKey, falling back to the next when only that's configured", async () => {
    // Mirrors mimo-v2.6-pro: prefer Token Plan ("xiaomi"), fall back to
    // API Credits when only that's configured.
    const tokenPlanOnly = await makeStorage();
    await tokenPlanOnly.setCredentials("xiaomi", {
      accessToken: "tp-key",
      refreshToken: "",
      expiresAt: Date.now() + 1_000_000,
      baseUrl: "https://token-plan-sgp.xiaomimimo.com/v1",
    });
    expect(
      (
        await tokenPlanOnly.resolveCredentials("xiaomi", {
          storageKeys: ["xiaomi", XIAOMI_CREDITS_KEY],
        })
      ).accessToken,
    ).toBe("tp-key");

    const creditsOnly = await makeStorage();
    await creditsOnly.setCredentials(XIAOMI_CREDITS_KEY, {
      accessToken: "credits-key",
      refreshToken: "",
      expiresAt: Date.now() + 1_000_000,
      baseUrl: "https://api.xiaomimimo.com/v1",
    });
    expect(
      (
        await creditsOnly.resolveCredentials("xiaomi", {
          storageKeys: ["xiaomi", XIAOMI_CREDITS_KEY],
        })
      ).accessToken,
    ).toBe("credits-key");

    const both = await makeStorage();
    await both.setCredentials("xiaomi", {
      accessToken: "tp-key",
      refreshToken: "",
      expiresAt: Date.now() + 1_000_000,
      baseUrl: "https://token-plan-sgp.xiaomimimo.com/v1",
    });
    await both.setCredentials(XIAOMI_CREDITS_KEY, {
      accessToken: "credits-key",
      refreshToken: "",
      expiresAt: Date.now() + 1_000_000,
      baseUrl: "https://api.xiaomimimo.com/v1",
    });
    // Both configured — the FIRST preference (Token Plan) wins.
    expect(
      (await both.resolveCredentials("xiaomi", { storageKeys: ["xiaomi", XIAOMI_CREDITS_KEY] }))
        .accessToken,
    ).toBe("tp-key");
  });

  it("pins each Xiaomi credential saved without a baseUrl to its own host", async () => {
    // Regression: a legacy host-less Token Plan entry sent UltraSpeed to the
    // API Credits host (the transport's host-less default), which rejects it.
    const storage = await makeStorage();
    await storage.setCredentials("xiaomi", {
      accessToken: "tp-key",
      refreshToken: "",
      expiresAt: Date.now() + 1_000_000,
    });
    await storage.setCredentials(XIAOMI_CREDITS_KEY, {
      accessToken: "credits-key",
      refreshToken: "",
      expiresAt: Date.now() + 1_000_000,
    });
    const tokenPlan = await storage.resolveCredentials("xiaomi", {
      storageKeys: ["xiaomi", XIAOMI_CREDITS_KEY],
    });
    expect(tokenPlan.baseUrl).toBe("https://token-plan-sgp.xiaomimimo.com/v1");
    expect((await storage.resolveCredentials("xiaomi")).baseUrl).toBe(
      "https://token-plan-sgp.xiaomimimo.com/v1",
    );
    const credits = await storage.resolveCredentials("xiaomi", {
      storageKeys: [XIAOMI_CREDITS_KEY],
    });
    expect(credits.baseUrl).toBe("https://api.xiaomimimo.com/v1");
  });

  it("resolveCredentials throws NotLoggedInError when none of the requested storageKeys are configured", async () => {
    const storage = await makeStorage();
    await expect(
      storage.resolveCredentials("xiaomi", { storageKeys: [XIAOMI_CREDITS_KEY] }),
    ).rejects.toThrow(NotLoggedInError);
    await expect(
      storage.resolveCredentials("xiaomi", { storageKeys: ["xiaomi", XIAOMI_CREDITS_KEY] }),
    ).rejects.toThrow(NotLoggedInError);
  });

  it("storageKeys of exactly [provider] falls through to normal provider resolution", async () => {
    const storage = await makeStorage();
    await storage.setCredentials("xiaomi", {
      accessToken: "tp-key",
      refreshToken: "",
      expiresAt: Date.now() + 1_000_000,
      baseUrl: "https://token-plan-sgp.xiaomimimo.com/v1",
    });
    const creds = await storage.resolveCredentials("xiaomi", { storageKeys: ["xiaomi"] });
    expect(creds.accessToken).toBe("tp-key");
  });

  it("pickStorageKey returns the first key with stored credentials, or undefined", async () => {
    const storage = await makeStorage();
    expect(await storage.pickStorageKey(["xiaomi", XIAOMI_CREDITS_KEY])).toBeUndefined();

    await storage.setCredentials(XIAOMI_CREDITS_KEY, {
      accessToken: "credits-key",
      refreshToken: "",
      expiresAt: Date.now() + 1_000_000,
    });
    expect(await storage.pickStorageKey(["xiaomi", XIAOMI_CREDITS_KEY])).toBe(XIAOMI_CREDITS_KEY);

    await storage.setCredentials("xiaomi", {
      accessToken: "tp-key",
      refreshToken: "",
      expiresAt: Date.now() + 1_000_000,
    });
    // Order matters — "xiaomi" is listed first.
    expect(await storage.pickStorageKey(["xiaomi", XIAOMI_CREDITS_KEY])).toBe("xiaomi");
  });
});

describe("AuthStorage — Moonshot dual credential (Kimi OAuth vs. API key)", () => {
  const oauthCreds = () => ({
    accessToken: "kimi-oauth-token",
    refreshToken: "kimi-refresh",
    expiresAt: Date.now() + 1_000_000,
    baseUrl: "https://api.kimi.com/coding/v1",
  });
  const apiKeyCreds = () => ({
    accessToken: "moonshot-api-key",
    refreshToken: "",
    expiresAt: Date.now() + 1_000_000,
  });

  it("prefers the Kimi OAuth credential when both are configured", async () => {
    const storage = await makeStorage();
    await storage.setCredentials("moonshot", apiKeyCreds());
    await storage.setCredentials(MOONSHOT_OAUTH_KEY, oauthCreds());
    const creds = await storage.resolveCredentials("moonshot", { storageKeys: ["moonshot"] });
    expect(creds.accessToken).toBe("kimi-oauth-token");
    expect(await storage.isStaticApiKey("moonshot")).toBe(false);
  });

  it("falls back to the API key while the OAuth credential is marked usage-exhausted", async () => {
    const storage = await makeStorage();
    await storage.setCredentials("moonshot", apiKeyCreds());
    await storage.setCredentials(MOONSHOT_OAUTH_KEY, oauthCreds());

    await storage.markUsageExhausted(MOONSHOT_OAUTH_KEY);
    const creds = await storage.resolveCredentials("moonshot", { storageKeys: ["moonshot"] });
    expect(creds.accessToken).toBe("moonshot-api-key");
    // The API key is the active credential now — a 401 should clear it, not
    // force-refresh the sidelined OAuth token.
    expect(await storage.isStaticApiKey("moonshot")).toBe(true);
  });

  it("honors a provider-stated reset time (unix seconds) for the exhaustion mark", async () => {
    const storage = await makeStorage();
    await storage.setCredentials(MOONSHOT_OAUTH_KEY, oauthCreds());
    const resetsAt = Math.floor(Date.now() / 1000) + 3600;
    await storage.markUsageExhausted(MOONSHOT_OAUTH_KEY, resetsAt);
    const stored = await storage.getCredentials(MOONSHOT_OAUTH_KEY);
    expect(stored?.usageExhaustedUntil).toBe(resetsAt * 1000);
  });

  it("reports the active endpoint's baseUrl for endpoint-aware defaults", async () => {
    const storage = await makeStorage();
    // OAuth present → the managed Kimi For Coding endpoint.
    await storage.setCredentials(MOONSHOT_OAUTH_KEY, oauthCreds());
    expect(storage.getStoredBaseUrl("moonshot")).toBe("https://api.kimi.com/coding/v1");
    // The sync file read agrees (boot paths use it before AuthStorage exists).
    expect(readStoredBaseUrlSync(storage.path, "moonshot")).toBe("https://api.kimi.com/coding/v1");

    // API-key-only → no stored baseUrl (the public Moonshot API is the default).
    const keyOnly = await makeStorage();
    await keyOnly.setCredentials("moonshot", apiKeyCreds());
    expect(keyOnly.getStoredBaseUrl("moonshot")).toBeUndefined();

    // Usage-exhausted OAuth + API key configured → the key is active (public API).
    await storage.setCredentials("moonshot", apiKeyCreds());
    await storage.markUsageExhausted(MOONSHOT_OAUTH_KEY);
    expect(storage.getStoredBaseUrl("moonshot")).toBeUndefined();

    // Other providers read their own entry; unknown providers yield undefined.
    expect(storage.getStoredBaseUrl("anthropic")).toBeUndefined();
    expect(
      readStoredBaseUrlSync(path.join(os.tmpdir(), "does-not-exist.json"), "moonshot"),
    ).toBeUndefined();
  });

  it("resumes OAuth once the exhaustion mark lapses", async () => {
    const storage = await makeStorage();
    await storage.setCredentials("moonshot", apiKeyCreds());
    const oauth = oauthCreds();
    await storage.setCredentials(MOONSHOT_OAUTH_KEY, {
      ...oauth,
      usageExhaustedUntil: Date.now() - 1_000, // already lapsed
    });
    const creds = await storage.resolveCredentials("moonshot", { storageKeys: ["moonshot"] });
    expect(creds.accessToken).toBe("kimi-oauth-token");
  });

  it("still resolves OAuth when exhausted but no API key exists (real error must surface)", async () => {
    const storage = await makeStorage();
    await storage.setCredentials(MOONSHOT_OAUTH_KEY, oauthCreds());
    await storage.markUsageExhausted(MOONSHOT_OAUTH_KEY);
    const creds = await storage.resolveCredentials("moonshot", { storageKeys: ["moonshot"] });
    expect(creds.accessToken).toBe("kimi-oauth-token");
  });

  it("markUsageExhausted is a no-op when nothing is stored under the key", async () => {
    const storage = await makeStorage();
    await storage.markUsageExhausted(MOONSHOT_OAUTH_KEY);
    expect(await storage.getCredentials(MOONSHOT_OAUTH_KEY)).toBeUndefined();
  });

  it("treats the xAI API key as a static credential when no OAuth login exists", async () => {
    const storage = await makeStorage();
    await storage.setCredentials("xai", {
      accessToken: "xai-api-key",
      refreshToken: "",
      expiresAt: Date.now() + 1_000_000,
    });
    expect(await storage.isStaticApiKey("xai")).toBe(true);
    const creds = await storage.resolveCredentials("xai");
    expect(creds.accessToken).toBe("xai-api-key");
  });

  it("treats the Hugging Face token as a static, never-refreshed API key", async () => {
    const storage = await makeStorage();
    await storage.setCredentials("huggingface", {
      accessToken: "hf-token",
      refreshToken: "",
      expiresAt: Date.now() + 1_000_000,
    });
    expect(await storage.isStaticApiKey("huggingface")).toBe(true);
    const creds = await storage.resolveCredentials("huggingface");
    expect(creds.accessToken).toBe("hf-token");
  });

  it("persists the exhaustion mark so a new process (or another app window) sees it", async () => {
    const filePath = await tempAuthFile();
    tmpFiles.push(filePath);
    const storage = new AuthStorage(filePath);
    await storage.setCredentials("moonshot", apiKeyCreds());
    await storage.setCredentials(MOONSHOT_OAUTH_KEY, oauthCreds());
    await storage.markUsageExhausted(MOONSHOT_OAUTH_KEY);

    const secondProcess = new AuthStorage(filePath);
    const creds = await secondProcess.resolveCredentials("moonshot", {
      storageKeys: ["moonshot"],
    });
    expect(creds.accessToken).toBe("moonshot-api-key");
  });
});

// Grok rides the same dual-auth policy as Kimi. These assert the POLICY is
// generic (table-driven) rather than a Moonshot special case — the exact bug the
// hardcoded provider checks would have reintroduced for every new provider.
describe("AuthStorage — xAI dual credential (Grok OAuth vs. API key)", () => {
  const oauthCreds = () => ({
    accessToken: "grok-oauth-token",
    refreshToken: "grok-refresh",
    expiresAt: Date.now() + 1_000_000,
    baseUrl: "https://cli-chat-proxy.grok.com/v1",
  });
  const apiKeyCreds = () => ({
    accessToken: "xai-api-key",
    refreshToken: "",
    expiresAt: Date.now() + 1_000_000,
  });

  it("prefers the Grok OAuth credential when both are configured", async () => {
    const storage = await makeStorage();
    await storage.setCredentials("xai", apiKeyCreds());
    await storage.setCredentials(XAI_OAUTH_KEY, oauthCreds());
    // AgentSession passes storageKeys: ["xai"] — which must NOT shortcut past the
    // OAuth preference (the bug that once served the raw API key for Moonshot).
    const creds = await storage.resolveCredentials("xai", { storageKeys: ["xai"] });
    expect(creds.accessToken).toBe("grok-oauth-token");
    expect(creds.baseUrl).toBe("https://cli-chat-proxy.grok.com/v1");
    expect(await storage.isStaticApiKey("xai")).toBe(false);
  });

  it("falls back to the API key while the OAuth credential is usage-exhausted", async () => {
    const storage = await makeStorage();
    await storage.setCredentials("xai", apiKeyCreds());
    await storage.setCredentials(XAI_OAUTH_KEY, oauthCreds());

    await storage.markUsageExhausted(XAI_OAUTH_KEY);
    const creds = await storage.resolveCredentials("xai", { storageKeys: ["xai"] });
    expect(creds.accessToken).toBe("xai-api-key");
    // The key is active now, so its endpoint (public api.x.ai default) applies and
    // a 401 should clear it instead of force-refreshing the sidelined token.
    expect(storage.getStoredBaseUrl("xai")).toBeUndefined();
    expect(await storage.isStaticApiKey("xai")).toBe(true);
  });

  it("keeps serving OAuth when exhausted with no API key (real error must surface)", async () => {
    const storage = await makeStorage();
    await storage.setCredentials(XAI_OAUTH_KEY, oauthCreds());
    await storage.markUsageExhausted(XAI_OAUTH_KEY);
    const creds = await storage.resolveCredentials("xai", { storageKeys: ["xai"] });
    expect(creds.accessToken).toBe("grok-oauth-token");
  });

  it("resumes OAuth once the exhaustion mark lapses", async () => {
    const storage = await makeStorage();
    await storage.setCredentials("xai", apiKeyCreds());
    await storage.setCredentials(XAI_OAUTH_KEY, {
      ...oauthCreds(),
      usageExhaustedUntil: Date.now() - 1_000,
    });
    const creds = await storage.resolveCredentials("xai", { storageKeys: ["xai"] });
    expect(creds.accessToken).toBe("grok-oauth-token");
  });

  it("reports the Grok CLI proxy as the active endpoint while OAuth is live", async () => {
    const storage = await makeStorage();
    await storage.setCredentials(XAI_OAUTH_KEY, oauthCreds());
    expect(storage.getStoredBaseUrl("xai")).toBe("https://cli-chat-proxy.grok.com/v1");
    // Boot paths read the file synchronously before AuthStorage exists — agree.
    expect(readStoredBaseUrlSync(storage.path, "xai")).toBe("https://cli-chat-proxy.grok.com/v1");
  });

  it("either credential satisfies hasProviderAuth", async () => {
    const storage = await makeStorage();
    expect(await storage.hasProviderAuth("xai")).toBe(false);
    await storage.setCredentials(XAI_OAUTH_KEY, oauthCreds());
    expect(await storage.hasProviderAuth("xai")).toBe(true);

    const keyOnly = await makeStorage();
    await keyOnly.setCredentials("xai", apiKeyCreds());
    expect(await keyOnly.hasProviderAuth("xai")).toBe(true);
  });

  it("exposes both storage keys in resolution order", () => {
    expect(providerStorageKeys("xai")).toEqual([XAI_OAUTH_KEY, "xai"]);
    expect(providerStorageKeys("moonshot")).toEqual([MOONSHOT_OAUTH_KEY, "moonshot"]);
    // Single-method providers are unaffected.
    expect(providerStorageKeys("anthropic")).toEqual(["anthropic"]);
    expect(dualAuthProvider("anthropic")).toBeUndefined();
  });
});

describe("AuthStorage — clearRejectedApiKey", () => {
  it("drops a rejected provider key but keeps a local endpoint's key", async () => {
    const storage = await makeStorage();
    await storage.setCredentials("glm", {
      accessToken: "bad-key",
      refreshToken: "",
      expiresAt: Date.now() + 60_000,
    });
    await storage.setLocalEndpoint("custom-gw", "https://gw.example/v1", "sk-gateway");

    expect(await storage.clearRejectedApiKey("glm")).toBe(true);
    expect(await storage.clearRejectedApiKey("local:custom-gw")).toBe(false);

    expect(await storage.hasCredentials("glm")).toBe(false);
    expect((await storage.getCredentials("local:custom-gw"))?.accessToken).toBe("sk-gateway");
    expect(await storage.hasProviderAuth("local")).toBe(true);
  });
});

describe("AuthStorage — MiniMax key region", () => {
  async function storageWith(detect: (key: string) => Promise<string | undefined>) {
    const filePath = await tempAuthFile();
    tmpFiles.push(filePath);
    return { filePath, storage: new AuthStorage(filePath, { detectMiniMaxBaseUrl: detect }) };
  }
  const minimaxKey = (baseUrl?: string) => ({
    accessToken: "sk-cp-china",
    refreshToken: "",
    expiresAt: Date.now() + 60_000,
    ...(baseUrl ? { baseUrl } : {}),
  });

  it("saves the detected region on a key stored without one, and checks only once", async () => {
    const detect = vi.fn(async () => "https://api.minimax.cn/anthropic");
    const { filePath, storage } = await storageWith(detect);
    await storage.setCredentials("minimax", minimaxKey());

    expect((await storage.resolveCredentials("minimax")).baseUrl).toBe(
      "https://api.minimax.cn/anthropic",
    );
    expect(readStoredBaseUrlSync(filePath, "minimax")).toBe("https://api.minimax.cn/anthropic");

    await storage.resolveCredentials("minimax");
    expect(detect).toHaveBeenCalledTimes(1);
  });

  it("leaves the key untouched when the region can't be determined", async () => {
    const { filePath, storage } = await storageWith(async () => undefined);
    await storage.setCredentials("minimax", minimaxKey());

    expect((await storage.resolveCredentials("minimax")).baseUrl).toBeUndefined();
    expect(readStoredBaseUrlSync(filePath, "minimax")).toBeUndefined();
  });

  it("never re-checks a key that already has an endpoint", async () => {
    const detect = vi.fn(async () => "https://api.minimax.cn/anthropic");
    const { storage } = await storageWith(detect);
    await storage.setCredentials("minimax", minimaxKey("https://api.minimax.io/anthropic"));

    expect((await storage.resolveCredentials("minimax")).baseUrl).toBe(
      "https://api.minimax.io/anthropic",
    );
    expect(detect).not.toHaveBeenCalled();
  });
});

describe("AuthStorage — Xiaomi Token Plan cluster", () => {
  const SGP = "https://token-plan-sgp.xiaomimimo.com/v1";
  const AMS = "https://token-plan-ams.xiaomimimo.com/v1";
  async function storageWith(detect: (key: string) => Promise<string | undefined>) {
    const filePath = await tempAuthFile();
    tmpFiles.push(filePath);
    return {
      filePath,
      storage: new AuthStorage(filePath, { detectXiaomiTokenPlanBaseUrl: detect }),
    };
  }
  const tokenPlanKey = { accessToken: "tp-eu", refreshToken: "", expiresAt: 1, baseUrl: SGP };

  it("moves a Europe key rejected by Singapore to its own cluster instead of losing it", async () => {
    const { filePath, storage } = await storageWith(async () => AMS);
    await storage.setCredentials("xiaomi", tokenPlanKey);

    expect(await storage.relocateRegionalApiKey(["xiaomi", XIAOMI_CREDITS_KEY])).toBe(AMS);
    expect(readStoredBaseUrlSync(filePath, "xiaomi")).toBe(AMS);
    expect((await storage.resolveCredentials("xiaomi")).accessToken).toBe("tp-eu");
  });

  it("reports nothing to relocate when the key's own cluster rejected it", async () => {
    const { storage } = await storageWith(async () => SGP);
    await storage.setCredentials("xiaomi", tokenPlanKey);
    expect(await storage.relocateRegionalApiKey(["xiaomi"])).toBeUndefined();
  });

  it("never probes for non-regional keys", async () => {
    const detect = vi.fn(async () => AMS);
    const { storage } = await storageWith(detect);
    await storage.setCredentials(XIAOMI_CREDITS_KEY, { ...tokenPlanKey, accessToken: "sk-x" });
    await storage.setCredentials("glm", { ...tokenPlanKey, accessToken: "glm-key" });

    expect(await storage.relocateRegionalApiKey([XIAOMI_CREDITS_KEY])).toBeUndefined();
    expect(await storage.relocateRegionalApiKey(["glm"])).toBeUndefined();
    expect(detect).not.toHaveBeenCalled();
  });
});

describe("AuthStorage — Gemini Antigravity sign-in vs. AI Studio key", () => {
  const ANTIGRAVITY_URL = "https://daily-cloudcode-pa.googleapis.com";
  const SIGNIN_KEYS = [GEMINI_ANTIGRAVITY_KEY, GEMINI_API_KEY];
  const signIn = (overrides: Record<string, unknown> = {}) => ({
    ...oauthCreds("ag-token"),
    baseUrl: ANTIGRAVITY_URL,
    projectId: "proj-1",
    antigravityModels: ["gemini-4-hydrogen-sonar", "gemini-3.8-flash-tiered"],
    ...overrides,
  });
  const aiStudioKey = () => ({ ...oauthCreds("aistudio-key", "") });

  it("serves the sign-in to mapped models and the key to unmapped ones", async () => {
    const storage = await makeStorage();
    await storage.setCredentials(GEMINI_ANTIGRAVITY_KEY, signIn());
    await storage.setCredentials(GEMINI_API_KEY, aiStudioKey());
    expect(await storage.listProviders()).toEqual(["gemini"]);
    expect(await storage.hasProviderAuth("gemini")).toBe(true);
    expect(storage.getStoredBaseUrl("gemini")).toBe(ANTIGRAVITY_URL);

    await expect(
      storage.resolveCredentials("gemini", {
        storageKeys: SIGNIN_KEYS,
        model: "gemini-4-hydrogen",
      }),
    ).resolves.toMatchObject({ accessToken: "ag-token", projectId: "proj-1" });
    await expect(
      storage.resolveCredentials("gemini", {
        storageKeys: [GEMINI_API_KEY],
        model: "gemini-4-neon",
      }),
    ).resolves.toMatchObject({ accessToken: "aistudio-key", baseUrl: GEMINI_API_KEY_BASE_URL });
  });

  it("serves Claude through Google from the sign-in, never the AI Studio key", async () => {
    const storage = await makeStorage();
    await storage.setCredentials(GEMINI_API_KEY, aiStudioKey());
    const claude = ["claude-opus-5-5-low", "claude-opus-5-5-medium", "claude-opus-5-5-high"];
    await storage.setCredentials(GEMINI_ANTIGRAVITY_KEY, signIn({ antigravityModels: claude }));
    await expect(
      storage.resolveCredentials("gemini", {
        storageKeys: [GEMINI_ANTIGRAVITY_KEY],
        model: "google-claude-opus-5-5",
      }),
    ).resolves.toMatchObject({ accessToken: "ag-token", projectId: "proj-1" });

    // Every thinking level must be listed; a missing one would 404 mid-session.
    await storage.setCredentials(
      GEMINI_ANTIGRAVITY_KEY,
      signIn({ antigravityModels: claude.slice(0, 2) }),
    );
    const err = await storage
      .resolveCredentials("gemini", {
        storageKeys: [GEMINI_ANTIGRAVITY_KEY],
        model: "google-claude-opus-5-5",
      })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NotLoggedInError);
    expect(err).not.toBeInstanceOf(GeminiModelNeedsApiKeyError);
    expect((err as Error).message).toBe(
      "google-claude-opus-5-5 isn't in this Google account's model list.",
    );
  });

  it("asks for an AI Studio key when an unmapped model has none", async () => {
    const storage = await makeStorage();
    await storage.setCredentials(GEMINI_ANTIGRAVITY_KEY, signIn());
    const err = await storage
      .resolveCredentials("gemini", { storageKeys: [GEMINI_API_KEY], model: "gemini-4-neon" })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GeminiModelNeedsApiKeyError);
    expect(err).toBeInstanceOf(NotLoggedInError);
    expect((err as Error).message).toBe(
      "Gemini 4 Neon isn't available through the Google sign-in. Add a Google AI Studio API key to use it.",
    );
  });

  it("falls to the key when the account's catalogue lacks a mapped model", async () => {
    const storage = await makeStorage();
    await storage.setCredentials(
      GEMINI_ANTIGRAVITY_KEY,
      signIn({ antigravityModels: ["gemini-3.8-flash-tiered"] }),
    );
    await expect(
      storage.resolveCredentials("gemini", {
        storageKeys: SIGNIN_KEYS,
        model: "gemini-4-hydrogen",
      }),
    ).rejects.toBeInstanceOf(GeminiModelNeedsApiKeyError);
    await storage.setCredentials(GEMINI_API_KEY, aiStudioKey());
    await expect(
      storage.resolveCredentials("gemini", {
        storageKeys: SIGNIN_KEYS,
        model: "gemini-4-hydrogen",
      }),
    ).resolves.toMatchObject({ accessToken: "aistudio-key" });
  });

  it("serves the key while the sign-in is exhausted, and the sign-in when no key exists", async () => {
    const storage = await makeStorage();
    await storage.setCredentials(GEMINI_ANTIGRAVITY_KEY, signIn());
    await storage.markUsageExhausted(GEMINI_ANTIGRAVITY_KEY, Math.floor(Date.now() / 1000) + 3600);
    const opts = { storageKeys: SIGNIN_KEYS, model: "gemini-4-hydrogen" };
    await expect(storage.resolveCredentials("gemini", opts)).resolves.toMatchObject({
      accessToken: "ag-token",
    });
    expect(await storage.isStaticApiKey("gemini", SIGNIN_KEYS)).toBe(false);

    await storage.setCredentials(GEMINI_API_KEY, aiStudioKey());
    await expect(storage.resolveCredentials("gemini", opts)).resolves.toMatchObject({
      accessToken: "aistudio-key",
    });
    expect(storage.getStoredBaseUrl("gemini")).toBe(GEMINI_API_KEY_BASE_URL);
    expect(await storage.isStaticApiKey("gemini", SIGNIN_KEYS)).toBe(true);
  });

  it("drops only the sign-in on invalid_grant and falls back to the key", async () => {
    const storage = await makeStorage();
    await storage.setCredentials(GEMINI_ANTIGRAVITY_KEY, signIn({ expiresAt: Date.now() - 1 }));
    await storage.setCredentials(GEMINI_API_KEY, aiStudioKey());
    refreshAntigravityToken.mockRejectedValueOnce(
      new Error('Google token request failed (400): {"error":"invalid_grant"}'),
    );
    await expect(
      storage.resolveCredentials("gemini", {
        storageKeys: SIGNIN_KEYS,
        model: "gemini-4-hydrogen",
      }),
    ).resolves.toMatchObject({ accessToken: "aistudio-key" });
    expect(await storage.hasCredentials(GEMINI_ANTIGRAVITY_KEY)).toBe(false);
    expect(await storage.hasCredentials(GEMINI_API_KEY)).toBe(true);
  });

  it("says the sign-in expired when the grant dies and no key exists", async () => {
    const storage = await makeStorage();
    await storage.setCredentials(GEMINI_ANTIGRAVITY_KEY, signIn({ expiresAt: Date.now() - 1 }));
    refreshAntigravityToken.mockRejectedValueOnce(
      new Error("Google token request failed (400): invalid_grant"),
    );
    const err = await storage
      .resolveCredentials("gemini", { storageKeys: SIGNIN_KEYS })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NotLoggedInError);
    expect((err as Error).message).toBe("Google sign-in expired. Sign in again under Gemini.");
  });

  it("keeps projectId and the model list across a refresh", async () => {
    const storage = await makeStorage();
    await storage.setCredentials(
      GEMINI_ANTIGRAVITY_KEY,
      signIn({ expiresAt: Date.now() - 1, refreshToken: "ag-refresh" }),
    );
    refreshAntigravityToken.mockResolvedValueOnce({
      accessToken: "ag-fresh",
      refreshToken: "ag-refresh",
      expiresAt: Date.now() + 3_600_000,
      baseUrl: ANTIGRAVITY_URL,
    });
    const creds = await storage.resolveCredentials("gemini", { storageKeys: SIGNIN_KEYS });
    expect(refreshAntigravityToken).toHaveBeenCalledWith("ag-refresh");
    expect(creds).toMatchObject({
      accessToken: "ag-fresh",
      projectId: "proj-1",
      antigravityModels: ["gemini-4-hydrogen-sonar", "gemini-3.8-flash-tiered"],
    });
    expect(await storage.getCredentials(GEMINI_ANTIGRAVITY_KEY)).toMatchObject({
      accessToken: "ag-fresh",
      projectId: "proj-1",
    });
  });

  it("treats the active sign-in as refreshable and never clears it as a rejected key", async () => {
    const storage = await makeStorage();
    await storage.setCredentials(GEMINI_ANTIGRAVITY_KEY, signIn());
    await storage.setCredentials(GEMINI_API_KEY, aiStudioKey());
    expect(await storage.isStaticApiKey("gemini")).toBe(false);
    expect(await storage.isStaticApiKey("gemini", SIGNIN_KEYS)).toBe(false);
    expect(await storage.isStaticApiKey("gemini", [GEMINI_API_KEY])).toBe(true);
    expect(await storage.clearRejectedApiKey(GEMINI_ANTIGRAVITY_KEY)).toBe(false);
    expect(await storage.hasCredentials(GEMINI_ANTIGRAVITY_KEY)).toBe(true);
  });

  it("finishes a missing account setup once and saves it", async () => {
    const storage = await makeStorage();
    await storage.setCredentials(
      GEMINI_ANTIGRAVITY_KEY,
      signIn({ projectId: undefined, antigravityModels: undefined }),
    );
    discoverAntigravityAccount.mockResolvedValue({
      projectId: "proj-new",
      models: ["gemini-4-hydrogen-sonar"],
    });
    const opts = { storageKeys: SIGNIN_KEYS, model: "gemini-4-hydrogen" };
    const [a, b] = await Promise.all([
      storage.resolveCredentials("gemini", opts),
      storage.resolveCredentials("gemini", opts),
    ]);
    expect(a.projectId).toBe("proj-new");
    expect(b.projectId).toBe("proj-new");
    await storage.resolveCredentials("gemini", opts);
    expect(discoverAntigravityAccount).toHaveBeenCalledTimes(1);
    expect(discoverAntigravityAccount).toHaveBeenCalledWith("ag-token");
    expect(await storage.getCredentials(GEMINI_ANTIGRAVITY_KEY)).toMatchObject({
      projectId: "proj-new",
      antigravityModels: ["gemini-4-hydrogen-sonar"],
    });
  });

  it("falls back to the key when account setup fails, or throws the setup error", async () => {
    const storage = await makeStorage();
    await storage.setCredentials(GEMINI_ANTIGRAVITY_KEY, signIn({ projectId: undefined }));
    discoverAntigravityAccount.mockRejectedValue(new Error("HTTP 500"));
    const err = await storage
      .resolveCredentials("gemini", { storageKeys: SIGNIN_KEYS })
      .catch((e: unknown) => e);
    expect((err as Error).message).toBe(
      "Couldn't finish Google account setup. Sign in again under Gemini.",
    );
    expect((err as { source?: string }).source).toBe("auth");

    await storage.setCredentials(GEMINI_API_KEY, aiStudioKey());
    await expect(
      storage.resolveCredentials("gemini", { storageKeys: SIGNIN_KEYS }),
    ).resolves.toMatchObject({ accessToken: "aistudio-key" });
  });
});

describe("AuthStorage — fleet leases (controller is the only refresher)", () => {
  const lease = (accessToken: string, expiresAt: number) => ({
    accessToken,
    refreshToken: "",
    expiresAt,
    leased: true,
    leasedFrom: "studio",
  });

  it("serves a live lease without refreshing", async () => {
    const storage = await makeStorage();
    await storage.setCredentials("openai", lease("leased-token", Date.now() + 60_000));
    expect((await storage.resolveCredentials("openai")).accessToken).toBe("leased-token");
    expect(await storage.listLeasedProviders()).toEqual(["openai"]);
    expect(refreshOpenAIToken).not.toHaveBeenCalled();
  });

  it("never refreshes or deletes an expired lease; the error names it", async () => {
    const storage = await makeStorage();
    await storage.setCredentials("openai", lease("old-token", Date.now() - 1_000));
    const err = await storage.resolveCredentials("openai").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LeaseExpiredError);
    expect(err).toBeInstanceOf(NotLoggedInError);
    expect((err as Error).message).toMatch(/leased from studio has expired/);
    expect((err as Error).message).toMatch(/ezcoder login/);
    // A rejected (401) live lease: same, no refresh, no delete.
    await storage.setCredentials("openai", lease("live-token", Date.now() + 60_000));
    await expect(
      storage.resolveCredentials("openai", { forceRefresh: true, rejectedToken: "live-token" }),
    ).rejects.toBeInstanceOf(LeaseExpiredError);
    expect(refreshOpenAIToken).not.toHaveBeenCalled();
    const onDisk = JSON.parse(await fs.readFile(storage.path, "utf8"));
    expect(onDisk.openai.accessToken).toBe("live-token");
    expect(await storage.clearRejectedApiKey("openai")).toBe(false);
    expect(JSON.parse(await fs.readFile(storage.path, "utf8")).openai.leased).toBe(true);
  });

  it("adopts a renewed lease the controller wrote meanwhile", async () => {
    const storage = await makeStorage();
    await storage.setCredentials("openai", lease("old-token", Date.now() + 60_000));
    await storage.resolveCredentials("openai");
    const other = new AuthStorage(storage.path);
    await other.setCredentials("openai", lease("renewed", Date.now() + 60_000));
    const creds = await storage.resolveCredentials("openai", {
      forceRefresh: true,
      rejectedToken: "old-token",
    });
    expect(creds.accessToken).toBe("renewed");
    expect(refreshOpenAIToken).not.toHaveBeenCalled();
  });

  it("a non-leased credential still refreshes and is deleted on invalid_grant", async () => {
    const storage = await makeStorage();
    await storage.setCredentials("openai", {
      accessToken: "own",
      refreshToken: "own-refresh",
      expiresAt: Date.now() - 1_000,
    });
    refreshOpenAIToken.mockRejectedValueOnce(
      new Error("Token refresh failed (400): invalid_grant"),
    );
    const err = await storage.resolveCredentials("openai").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NotLoggedInError);
    expect(err).not.toBeInstanceOf(LeaseExpiredError);
    expect(refreshOpenAIToken).toHaveBeenCalledWith("own-refresh");
    expect(JSON.parse(await fs.readFile(storage.path, "utf8")).openai).toBeUndefined();
  });
});
