import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ANTIGRAVITY_BASE_URL } from "@prestyj/ai";
import { configureAppDataDir } from "../paths.js";
import {
  ANTIGRAVITY_DEFAULT_PROJECT_ID,
  AntigravitySetupError,
  antigravityClientCredentials,
  isAntigravityConfigured,
  discoverAntigravityAccount,
  loginAntigravity,
  refreshAntigravityToken,
} from "./antigravity.js";
import type { OAuthLoginCallbacks } from "./types.js";

const originalFetch = globalThis.fetch;

beforeEach(() => {
  vi.stubEnv("EZCODER_ANTIGRAVITY_CLIENT_ID", "test-client-id");
  vi.stubEnv("EZCODER_ANTIGRAVITY_CLIENT_SECRET", "test-client-secret");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

type Route = (url: string, init: RequestInit) => Response;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function mockFetch(routes: Record<string, Route>): ReturnType<typeof vi.fn> {
  const fn = vi.fn(async (input: string | URL, init: RequestInit) => {
    const url = String(input);
    const key = Object.keys(routes).find((k) => url.includes(k));
    if (!key) throw new Error(`unexpected fetch ${url}`);
    return routes[key]!(url, init);
  });
  globalThis.fetch = fn as unknown as typeof fetch;
  return fn;
}

const tokenRoute: Route = () =>
  jsonResponse({ access_token: "access-1", refresh_token: "refresh-1", expires_in: 3600 });
const modelsRoute: Route = () =>
  jsonResponse({
    models: {
      "gemini-3.8-flash-tiered": { displayName: "Gemini 3.8 Flash" },
      "internal-model": { isInternal: true },
    },
  });

function pasteCallbacks(): OAuthLoginCallbacks {
  let authUrl = "";
  return {
    onOpenUrl: (url) => {
      authUrl = url;
    },
    onStatus: () => {},
    onPromptCode: async () => {
      const state = new URL(authUrl).searchParams.get("state");
      return `http://localhost:51121/oauth-callback?code=auth-code-123&state=${state}`;
    },
  };
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe("loginAntigravity", () => {
  it("exchanges the code and stores the existing project and model catalogue", async () => {
    const fetchMock = mockFetch({
      "oauth2.googleapis.com/token": tokenRoute,
      ":loadCodeAssist": () => jsonResponse({ cloudaicompanionProject: "proj-1" }),
      ":fetchAvailableModels": modelsRoute,
    });

    const creds = await loginAntigravity(pasteCallbacks());

    expect(creds).toMatchObject({
      accessToken: "access-1",
      refreshToken: "refresh-1",
      baseUrl: ANTIGRAVITY_BASE_URL,
      projectId: "proj-1",
      antigravityModels: ["gemini-3.8-flash-tiered"],
    });
    const tokenCall = fetchMock.mock.calls.find(([u]) => String(u).includes("/token"))!;
    const body = new URLSearchParams(String(tokenCall[1].body));
    expect(body.get("grant_type")).toBe("authorization_code");
    expect(body.get("code")).toBe("auth-code-123");
    expect(body.get("redirect_uri")).toBe("http://localhost:51121/oauth-callback");
    expect(body.get("code_verifier")).toBeTruthy();
    const modelsCall = fetchMock.mock.calls.find(([u]) => String(u).includes("fetchAvailable"))!;
    expect(String(modelsCall[0])).toBe(`${ANTIGRAVITY_BASE_URL}/v1internal:fetchAvailableModels`);
    expect((modelsCall[1].headers as Record<string, string>)["User-Agent"]).toMatch(
      /^antigravity\/\S+ \S+\/\S+$/,
    );
  });

  it("onboards an account that has no project yet", async () => {
    const fetchMock = mockFetch({
      "oauth2.googleapis.com/token": tokenRoute,
      ":loadCodeAssist": () =>
        jsonResponse({ allowedTiers: [{ id: "standard-tier", isDefault: true }] }),
      ":onboardUser": () =>
        jsonResponse({ done: true, response: { cloudaicompanionProject: { id: "proj-new" } } }),
      ":fetchAvailableModels": modelsRoute,
    });

    const creds = await loginAntigravity(pasteCallbacks());

    expect(creds.projectId).toBe("proj-new");
    const onboard = fetchMock.mock.calls.find(([u]) => String(u).includes("onboardUser"))!;
    expect(JSON.parse(String(onboard[1].body))).toMatchObject({ tierId: "standard-tier" });
  });

  it("fails with Google's reason when account setup is refused", async () => {
    mockFetch({
      "oauth2.googleapis.com/token": tokenRoute,
      ":loadCodeAssist": () =>
        jsonResponse({ error: { message: "The caller does not have permission" } }, 403),
    });

    const err = await loginAntigravity(pasteCallbacks()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AntigravitySetupError);
    expect((err as Error).message).toBe(
      "Google account setup failed: The caller does not have permission. Try signing in again.",
    );
  });

  it("names the HTTP status when Google gives no reason", async () => {
    mockFetch({ ":loadCodeAssist": () => new Response("oops", { status: 500 }) });
    await expect(discoverAntigravityAccount("token")).rejects.toThrow(
      "Google account setup failed: HTTP 500. Try signing in again.",
    );
  });
});

describe("refreshAntigravityToken", () => {
  it("keeps the old refresh token when Google does not rotate it", async () => {
    const fetchMock = mockFetch({
      "oauth2.googleapis.com/token": () => jsonResponse({ access_token: "new", expires_in: 60 }),
    });
    const creds = await refreshAntigravityToken("refresh-1");
    expect(creds).toMatchObject({
      accessToken: "new",
      refreshToken: "refresh-1",
      baseUrl: ANTIGRAVITY_BASE_URL,
    });
    const body = new URLSearchParams(String(fetchMock.mock.calls[0]![1].body));
    expect(body.get("grant_type")).toBe("refresh_token");
    expect(body.get("client_secret")).toBeTruthy();
  });

  it("surfaces invalid_grant with the status the auth store treats as a dead grant", async () => {
    mockFetch({
      "oauth2.googleapis.com/token": () => jsonResponse({ error: "invalid_grant" }, 400),
    });
    await expect(refreshAntigravityToken("dead")).rejects.toThrow(/\(400\).*invalid_grant/);
  });
});

describe("discoverAntigravityAccount with no project from Google", () => {
  const NOT_SUPPORTED =
    "This client is no longer supported for Gemini Code Assist for individuals.";
  const noProjectRoutes = {
    ":loadCodeAssist": () =>
      jsonResponse({
        allowedTiers: [{ id: "free-tier", isDefault: true }],
        ineligibleTiers: [{ reasonMessage: NOT_SUPPORTED }],
      }),
    ":onboardUser": () => jsonResponse({ done: true, response: {} }),
  } satisfies Record<string, Route>;

  it("uses Antigravity's default project when it serves models", async () => {
    const fetchMock = mockFetch({ ...noProjectRoutes, ":fetchAvailableModels": modelsRoute });

    const account = await discoverAntigravityAccount("token");

    expect(account).toEqual({
      projectId: ANTIGRAVITY_DEFAULT_PROJECT_ID,
      models: ["gemini-3.8-flash-tiered"],
    });
    const modelsCall = fetchMock.mock.calls.find(([u]) => String(u).includes("fetchAvailable"))!;
    expect(JSON.parse(String(modelsCall[1].body))).toEqual({
      project: ANTIGRAVITY_DEFAULT_PROJECT_ID,
    });
  });

  it("keeps Google's reason when the default project serves nothing", async () => {
    mockFetch({ ...noProjectRoutes, ":fetchAvailableModels": () => jsonResponse({ models: {} }) });
    await expect(discoverAntigravityAccount("token")).rejects.toThrow(
      `Google account setup failed: ${NOT_SUPPORTED} Try signing in again.`,
    );
  });

  it("never falls back when the setup call itself fails", async () => {
    const fetchMock = mockFetch({
      ":loadCodeAssist": () => new Response("busy", { status: 503 }),
      ":fetchAvailableModels": modelsRoute,
    });
    await expect(discoverAntigravityAccount("token")).rejects.toThrow("HTTP 503");
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes("fetchAvailable"))).toBe(false);
  });
});

describe("Antigravity client credentials", () => {
  let dir: string;
  beforeEach(() => {
    vi.stubEnv("EZCODER_ANTIGRAVITY_CLIENT_ID", "");
    vi.stubEnv("EZCODER_ANTIGRAVITY_CLIENT_SECRET", "");
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ez-antigravity-"));
    configureAppDataDir(dir);
  });
  afterEach(() => {
    configureAppDataDir(undefined);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("is not configured without the env vars or the local file", () => {
    expect(antigravityClientCredentials()).toBeUndefined();
    expect(isAntigravityConfigured()).toBe(false);
  });

  it("reads the client from antigravity.json in the app data folder", () => {
    fs.writeFileSync(
      path.join(dir, "antigravity.json"),
      JSON.stringify({ clientId: " file-id ", clientSecret: "file-secret" }),
    );
    expect(antigravityClientCredentials()).toEqual({
      clientId: "file-id",
      clientSecret: "file-secret",
    });
  });

  it("ignores a file missing either value", () => {
    fs.writeFileSync(path.join(dir, "antigravity.json"), JSON.stringify({ clientId: "id" }));
    expect(isAntigravityConfigured()).toBe(false);
  });

  it("prefers the env vars over the file", () => {
    fs.writeFileSync(
      path.join(dir, "antigravity.json"),
      JSON.stringify({ clientId: "file-id", clientSecret: "file-secret" }),
    );
    vi.stubEnv("EZCODER_ANTIGRAVITY_CLIENT_ID", "env-id");
    vi.stubEnv("EZCODER_ANTIGRAVITY_CLIENT_SECRET", "env-secret");
    expect(antigravityClientCredentials()).toEqual({
      clientId: "env-id",
      clientSecret: "env-secret",
    });
  });

  it("refuses to refresh without a client, before calling Google", async () => {
    const fetchMock = mockFetch({});
    await expect(refreshAntigravityToken("refresh")).rejects.toThrow(
      "Google (Antigravity) sign-in isn't set up on this machine",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
