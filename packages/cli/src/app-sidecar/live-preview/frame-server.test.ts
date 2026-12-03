import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAskUserBridge } from "@prestyj/engine/internal/core/ask-user.js";
import { handleAuthRoutes } from "../auth-routes.js";
import type { SessionRouteContext } from "../route-context.js";
import type { SessionContext } from "../session-types.js";
import { createFrameServer, frameCsp, type FrameServer } from "./frame-server.js";

let dir: string;
let frame: FrameServer;
let port: number;
let calls: Array<{ url: string; method: string; session?: string }>;
let stopped: boolean;
let watching: Record<string, number>;
let tabDelay: Promise<void> | null;

const fakeSession = (id = "preview"): SessionContext =>
  ({
    id,
    handle: (_req: http.IncomingMessage, res: http.ServerResponse, url: string, method: string) => {
      calls.push({ url, method, ...(id === "preview" ? {} : { session: id }) });
      if (url === "/events") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(`data: {"type":"ready"}\n\n`);
        return;
      }
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ url }));
    },
  }) as unknown as SessionContext;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "ez-frame-"));
  await fs.mkdir(path.join(dir, "assets"));
  await fs.writeFile(path.join(dir, "frame.html"), "<!doctype html><title>frame</title>");
  await fs.writeFile(path.join(dir, "page.js"), "/* page */");
  await fs.writeFile(path.join(dir, "assets", "frame-abc.js"), "/* frame */");
  await fs.writeFile(path.join(os.tmpdir(), "ez-frame-secret.txt"), "secret");
  calls = [];
  stopped = false;
  watching = {};
  tabDelay = null;
  const sessions = new Map<string, SessionContext>();
  frame = createFrameServer({
    assetsDir: dir,
    tab: async (id) => {
      if (tabDelay) await tabDelay;
      if (stopped) return { status: 503, error: "Live preview has stopped." };
      const session = id === TAB ? fakeSession() : (sessions.get(id) ?? fakeSession(`s-${id}`));
      sessions.set(id, session);
      return {
        session,
        replay: [`data: {"type":"old"}\n\n`],
        watch: () => {
          watching[id] = (watching[id] ?? 0) + 1;
          return () => void watching[id]--;
        },
      };
    },
    config: () => ({ devUrl: "http://localhost:5173/", proxyOrigins: ["http://localhost:4100"] }),
    usage: async (provider) => ({ provider }),
  });
  port = await frame.listen(0);
});

afterEach(async () => {
  await frame.close();
  await fs.rm(dir, { recursive: true, force: true });
  await fs.rm(path.join(os.tmpdir(), "ez-frame-secret.txt"), { force: true });
});

function request(
  pathname: string,
  opts: { method?: string; headers?: Record<string, string>; until?: string; body?: string } = {},
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path: pathname,
        method: opts.method ?? "GET",
        headers: { host: `127.0.0.1:${port}`, ...opts.headers },
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (c: string) => {
          body += c;
          // Event streams never end: stop once the expected text arrived.
          if (opts.until && body.includes(opts.until)) {
            req.destroy();
            resolve({ status: res.statusCode ?? 0, headers: res.headers, body });
          }
        });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    req.on("error", (e) => (opts.until ? undefined : reject(e)));
    req.end(opts.method === "POST" ? (opts.body ?? "{}") : undefined);
  });
}

const TAB = "tab-00000001";
const frameHeaders = (tab = TAB) => ({
  "x-ez-live": "1",
  "x-ez-live-tab": tab,
  origin: `http://127.0.0.1:${port}`,
});
const getHeaders = (tab = TAB) => ({ "x-ez-live": "1", "x-ez-live-tab": tab });

describe("live preview frame server", () => {
  it("maps the allowed routes onto the preview session", async () => {
    const r = await request("/api/prompt", { method: "POST", headers: frameHeaders() });
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual({ url: "/prompt" });
    await request("/api/state", { headers: { ...getHeaders(), "sec-fetch-site": "same-origin" } });
    await request("/api/git/overview", { headers: getHeaders() });
    expect(calls).toEqual([
      { url: "/prompt", method: "POST" },
      { url: "/state", method: "GET" },
      { url: "/git/overview", method: "GET" },
    ]);
  });

  it("settles only the bound preview question through the guarded frame route and streams its ack", async () => {
    const replay: string[] = [];
    const broadcast = (type: string, data: unknown) =>
      replay.push(`data: ${JSON.stringify({ type, data })}\n\n`);
    const asks = createAskUserBridge({ broadcast: (prompt) => broadcast("ask_user", prompt) });
    const otherAsks = createAskUserBridge({ broadcast: () => {} });
    const questions = [
      { id: "q", kind: "choice" as const, question: "Which color?", options: [{ label: "Blue" }] },
    ];
    const result = asks.park({ questions });
    const otherResult = otherAsks.park({ questions });
    await frame.close();
    const ctx = {
      asks,
      broadcast,
      trophies: { count: async () => {} },
    } as unknown as SessionRouteContext;
    frame = createFrameServer({
      assetsDir: dir,
      usage: async () => ({}),
      config: () => ({ devUrl: "http://localhost:5173", proxyOrigins: [] }),
      tab: async () => ({
        session: {
          ...fakeSession(),
          handle: (req, res, url, method) => {
            if (url === "/events") return fakeSession().handle(req, res, url, method);
            expect(handleAuthRoutes(ctx, req, res, url, method)).toBe(true);
          },
        } as SessionContext,
        replay: [...replay],
        watch: () => () => {},
      }),
    });
    port = await frame.listen(0);
    const route = "/api/ask/ask-1";
    const body = JSON.stringify({ action: "answer", answers: { q: "Blue" } });
    expect((await request(route, { method: "POST", body })).status).toBe(403);
    expect(
      (
        await request(route, {
          method: "POST",
          headers: { ...frameHeaders(), origin: "http://localhost:4100" },
          body,
        })
      ).status,
    ).toBe(403);
    expect((await request(route, { headers: getHeaders() })).status).toBe(404);
    expect(asks.pendingCount).toBe(1);
    expect(
      (await request("/api/ask/ask-2", { method: "POST", headers: frameHeaders(), body })).status,
    ).toBe(409);
    expect(
      (
        await request(route, {
          method: "POST",
          headers: { ...frameHeaders(), "x-ez-session": "other" },
          body,
        })
      ).status,
    ).toBe(200);
    await expect(result).resolves.toEqual({ action: "answer", answers: { q: "Blue" } });
    expect(otherAsks.pendingCount).toBe(1);
    otherAsks.cancelAll();
    await otherResult;
    const events = await request("/api/events", {
      headers: getHeaders(),
      until: "ask_user_answered",
    });
    expect(events.body).toContain(
      JSON.stringify({
        type: "ask_user_answered",
        data: { id: "ask-1", answers: { q: "Blue" }, by: "user" },
      }),
    );
  });

  it("fails closed for anything not on the list", async () => {
    for (const p of ["/api/shell/run", "/api/session", "/api/tasks/run"]) {
      expect((await request(p, { method: "POST", headers: frameHeaders() })).status).toBe(404);
    }
    // Right path, wrong method.
    expect((await request("/api/prompt", { headers: getHeaders() })).status).toBe(404);
    expect(calls).toEqual([]);
  });

  it("rejects requests that don't come from the frame", async () => {
    const cases: Array<{ method?: string; headers: Record<string, string> }> = [
      // No custom header: a form post or a simple fetch from the page.
      { method: "POST", headers: { origin: `http://127.0.0.1:${port}` } },
      // The previewed page's own origin.
      { method: "POST", headers: { "x-ez-live": "1", origin: "http://localhost:4100" } },
      // A POST that carries no Origin at all.
      { method: "POST", headers: { "x-ez-live": "1" } },
      { headers: { "x-ez-live": "1", "sec-fetch-site": "cross-site" } },
      { headers: { "x-ez-live": "1", "sec-fetch-site": "same-site" } },
    ];
    for (const c of cases) {
      const r = await request("/api/prompt", { method: c.method, headers: c.headers });
      expect(r.status).toBe(403);
    }
    expect(calls).toEqual([]);
  });

  it("rejects other Host names and grants no CORS on preflight", async () => {
    const r = await request("/api/state", {
      headers: { host: `localhost:${port}`, "x-ez-live": "1" },
    });
    expect(r.status).toBe(403);
    const pre = await request("/api/prompt", {
      method: "OPTIONS",
      headers: { origin: "http://localhost:4100", "access-control-request-method": "POST" },
    });
    expect(pre.status).toBe(204);
    expect(pre.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("streams events with what the session said before the page loaded", async () => {
    const r = await request("/api/events", { headers: getHeaders(), until: "old" });
    expect(r.body.indexOf("ready")).toBeLessThan(r.body.indexOf("old"));
    // The open stream keeps the tab's session; closing it lets the session go idle.
    await vi.waitFor(() => expect(watching[TAB]).toBe(0));
  });

  it("drops a stream whose browser left while its tab's session was starting", async () => {
    let start!: () => void;
    tabDelay = new Promise<void>((r) => (start = r));
    const req = http.request({
      host: "127.0.0.1",
      port,
      path: "/api/events",
      headers: { host: `127.0.0.1:${port}`, ...getHeaders() },
    });
    req.on("error", () => {});
    req.end();
    await new Promise((r) => setTimeout(r, 30));
    req.destroy();
    await new Promise((r) => setTimeout(r, 30));
    start();
    await new Promise((r) => setTimeout(r, 30));
    expect(calls).toEqual([]);
    expect(watching[TAB]).toBeUndefined();
  });

  it("sends each tab to its own session, and needs to know the tab", async () => {
    await request("/api/prompt", { method: "POST", headers: frameHeaders("tab-aaaaaaaa") });
    await request("/api/prompt", { method: "POST", headers: frameHeaders("tab-bbbbbbbb") });
    await request("/api/state", { headers: getHeaders("tab-aaaaaaaa") });
    expect(calls).toEqual([
      { url: "/prompt", method: "POST", session: "s-tab-aaaaaaaa" },
      { url: "/prompt", method: "POST", session: "s-tab-bbbbbbbb" },
      { url: "/state", method: "GET", session: "s-tab-aaaaaaaa" },
    ]);
    for (const tab of [undefined, "short", "../../etc/passwd-x"]) {
      const headers: Record<string, string> = { "x-ez-live": "1" };
      if (tab) headers["x-ez-live-tab"] = tab;
      expect((await request("/api/state", { headers })).status).toBe(400);
    }
    expect(calls).toHaveLength(3);
  });

  it("serves config and usage, and 503s once the preview stopped", async () => {
    const config = await request("/api/config", { headers: { "x-ez-live": "1" } });
    expect(JSON.parse(config.body)).toMatchObject({ devUrl: "http://localhost:5173/" });
    const usage = await request("/api/usage?provider=anthropic", { headers: { "x-ez-live": "1" } });
    expect(JSON.parse(usage.body)).toEqual({ provider: "anthropic" });
    expect(
      (await request("/api/usage?provider=openai", { headers: { "x-ez-live": "1" } })).status,
    ).toBe(400);
    stopped = true;
    expect((await request("/api/state", { headers: getHeaders() })).status).toBe(503);
  });

  it("serves the frame with frame-ancestors locked to the proxy, and nothing outside its folder", async () => {
    const page = await request("/frame");
    expect(page.status).toBe(200);
    expect(page.headers["content-security-policy"]).toContain(
      "frame-ancestors http://localhost:4100",
    );
    expect((await request("/page.js")).body).toBe("/* page */");
    expect((await request("/assets/frame-abc.js")).body).toBe("/* frame */");
    expect((await request("/assets/../../ez-frame-secret.txt")).status).toBe(404);
    expect((await request("/assets/%2e%2e/%2e%2e/ez-frame-secret.txt")).status).toBe(404);
  });

  it("refuses every parent when no proxy is running", () => {
    expect(frameCsp([])).toContain("frame-ancestors 'none'");
  });
});
