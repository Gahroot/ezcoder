import fs from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  GEMINI_ANTIGRAVITY_KEY,
  GEMINI_API_KEY,
  configureAppDataDir,
  loginAnthropic,
  loginAntigravity,
} from "@prestyj/core";
import { cancelAnthropicOAuth, handleAuthRoutes } from "./auth-routes.js";
import type { SessionRouteContext } from "./route-context.js";

vi.mock("@prestyj/core", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  loginAnthropic: vi.fn(),
  loginAntigravity: vi.fn(),
}));

const login = vi.mocked(loginAnthropic);
const creds = { accessToken: "fake", refreshToken: "fake-refresh", expiresAt: 9999 };

function createWindow(oauthInFlightProviders = new Set<string>()) {
  const broadcast = vi.fn();
  const broadcastAll = vi.fn();
  const setCredentials = vi.fn(async () => {});
  const ctx = {
    oauthAttempt: null,
    oauthInFlightProviders,
    broadcast,
    broadcastAll,
    auth: { setCredentials },
  } as unknown as SessionRouteContext;
  const post = (endpoint: string, body: unknown): Promise<number> => {
    const req = Readable.from([
      Buffer.from(JSON.stringify(body)),
    ]) as unknown as http.IncomingMessage;
    return new Promise((resolve) => {
      let status: number;
      const res = {
        writeHead(code: number) {
          status = code;
        },
        end() {
          resolve(status);
        },
      } as unknown as http.ServerResponse;
      expect(handleAuthRoutes(ctx, req, res, `/auth/oauth/${endpoint}`, "POST")).toBe(true);
    });
  };
  return {
    ctx,
    broadcast,
    broadcastAll,
    setCredentials,
    start: (attemptId: string) => post("start", { provider: "anthropic", attemptId }),
    code: (attemptId: string, code: string) => post("code", { attemptId, code }),
    cancel: (attemptId: string) => post("code", { attemptId, cancel: true }),
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

beforeEach(() => login.mockReset());

describe("desktop Anthropic OAuth cancellation", () => {
  it("rejects the abandoned paste prompt and ignores its late callbacks, requests, and cleanup", async () => {
    const finishOld = deferred<void>();
    const rejected = vi.fn();
    const exchange = vi.fn().mockResolvedValue(creds);
    login.mockImplementationOnce(async (cb) => {
      try {
        return await exchange(await cb.onPromptCode("old"));
      } catch (error) {
        rejected(error);
        await finishOld.promise;
        cb.onOpenUrl("https://test.invalid/stale");
        cb.onStatus("stale status");
        throw error;
      }
    });
    login.mockImplementationOnce(async (cb) => exchange(await cb.onPromptCode("retry")));
    const locks = new Set<string>();
    const first = createWindow(locks);
    const other = createWindow(locks);

    expect(await first.start("old")).toBe(202);
    expect(await other.start("other")).toBe(409);
    expect(await other.cancel("old")).toBe(200);
    expect(await other.start("other")).toBe(409); // another window cannot dismiss it
    expect(await first.cancel("old")).toBe(200);
    expect(rejected).toHaveBeenCalledOnce();
    expect(exchange).not.toHaveBeenCalled();
    expect(await first.start("new")).toBe(202);
    expect(first.broadcast).toHaveBeenCalledWith("auth_need_code", {
      provider: "anthropic",
      attemptId: "new",
      message: "retry",
    });

    finishOld.resolve();
    expect(await first.cancel("old")).toBe(200);
    expect(await first.code("old", "old-code")).toBe(409);
    expect(await other.start("other")).toBe(409); // old finally did not unlock the retry
    expect(first.broadcast.mock.calls.map(([type]) => type)).toEqual([
      "auth_need_code",
      "auth_need_code",
    ]);
    expect(await first.code("new", "new-code")).toBe(200);
    await vi.waitFor(() =>
      expect(first.broadcastAll).toHaveBeenCalledWith("auth_done", {
        provider: "anthropic",
        attemptId: "new",
      }),
    );
    expect(exchange.mock.calls).toEqual([["new-code"]]);
    expect(first.setCredentials).toHaveBeenCalledExactlyOnceWith("anthropic", creds);
    expect(locks.size).toBe(0);
  });

  it("releases a window's pending attempt on disposal and discards a late exchange result", async () => {
    const exchange = deferred<typeof creds>();
    login.mockImplementationOnce(async (cb) => {
      await cb.onPromptCode("old");
      return exchange.promise;
    });
    login.mockImplementationOnce(async (cb) => {
      await cb.onPromptCode("retry");
      return creds;
    });
    const locks = new Set<string>();
    const first = createWindow(locks);
    const retry = createWindow(locks);
    expect(await first.start("old")).toBe(202);
    expect(await first.code("old", "submitted")).toBe(200);
    cancelAnthropicOAuth(first.ctx);
    expect(await retry.start("new")).toBe(202);
    exchange.resolve(creds);
    expect(await retry.code("new", "replacement")).toBe(200);
    await vi.waitFor(() => expect(retry.setCredentials).toHaveBeenCalledOnce());
    expect(first.setCredentials).not.toHaveBeenCalled();
    expect(first.broadcastAll).not.toHaveBeenCalled();
  });
});

describe("desktop Gemini Antigravity sign-in", () => {
  beforeEach(() => {
    vi.stubEnv("EZCODER_ANTIGRAVITY_CLIENT_ID", "test-client-id");
    vi.stubEnv("EZCODER_ANTIGRAVITY_CLIENT_SECRET", "test-client-secret");
    return () => vi.unstubAllEnvs();
  });

  function geminiWindow() {
    const broadcast = vi.fn();
    const broadcastAll = vi.fn();
    const setCredentials = vi.fn(async () => {});
    const clearCredentials = vi.fn(async (_key: string) => {});
    const ctx = {
      oauthAttempt: null,
      oauthInFlightProviders: new Set<string>(),
      broadcast,
      broadcastAll,
      auth: { setCredentials, clearCredentials },
    } as unknown as SessionRouteContext;
    const post = (url: string, body: unknown): Promise<number> =>
      new Promise((resolve) => {
        const req = Readable.from([
          Buffer.from(JSON.stringify(body)),
        ]) as unknown as http.IncomingMessage;
        let status: number;
        const res = {
          writeHead(code: number) {
            status = code;
          },
          end() {
            resolve(status);
          },
        } as unknown as http.ServerResponse;
        expect(handleAuthRoutes(ctx, req, res, url, "POST")).toBe(true);
      });
    return { broadcastAll, setCredentials, clearCredentials, post };
  }

  it("refuses the sign-in where no Antigravity client is set up", async () => {
    vi.stubEnv("EZCODER_ANTIGRAVITY_CLIENT_ID", "");
    vi.stubEnv("EZCODER_ANTIGRAVITY_CLIENT_SECRET", "");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ez-auth-routes-"));
    configureAppDataDir(dir);
    try {
      const w = geminiWindow();
      expect(await w.post("/auth/oauth/start", { provider: "gemini", attemptId: "a0" })).toBe(400);
      expect(loginAntigravity).not.toHaveBeenCalled();
    } finally {
      configureAppDataDir(undefined);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("stores the Antigravity sign-in under its own key", async () => {
    const agCreds = { ...creds, projectId: "proj-1", antigravityModels: ["gemini-pro-agent"] };
    vi.mocked(loginAntigravity).mockResolvedValueOnce(agCreds);
    const w = geminiWindow();
    expect(await w.post("/auth/oauth/start", { provider: "gemini", attemptId: "a1" })).toBe(202);
    await vi.waitFor(() =>
      expect(w.broadcastAll).toHaveBeenCalledWith("auth_done", {
        provider: "gemini",
        attemptId: "a1",
      }),
    );
    expect(w.setCredentials).toHaveBeenCalledExactlyOnceWith(GEMINI_ANTIGRAVITY_KEY, agCreds);
  });

  it.each([
    ["oauth", [GEMINI_ANTIGRAVITY_KEY]],
    ["apikey", [GEMINI_API_KEY]],
    [undefined, [GEMINI_ANTIGRAVITY_KEY, GEMINI_API_KEY]],
  ])("logout method %s clears only its Gemini credential", async (method, cleared) => {
    const w = geminiWindow();
    expect(await w.post("/auth/logout", { provider: "gemini", method })).toBe(200);
    expect(w.clearCredentials.mock.calls.map(([key]) => key)).toEqual(cleared);
  });
});
