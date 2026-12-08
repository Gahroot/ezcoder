// Behaviour of the vendored templates themselves: native framework objects for middleware-based
// auth (Express/Passport-style, Fastify, Hono) and the Next.js server-action helper.
import { createHmac } from "node:crypto";
import fs from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { callWorkbenchAction, startWorkbenchSession } from "./app-actions.js";
import { clearAppCatalogCache } from "./client.js";
import { listen } from "./__fixtures__/v2-app.js";

/* eslint-disable @typescript-eslint/no-explicit-any -- templates are loaded at runtime, outside src */
const assets = new URL("../../assets/workbench/", import.meta.url);
const load = async (name: string): Promise<any> => import(new URL(name, assets).href);
const runtime = await load("runtime.ts");
const nodeGlue = await load("node.ts");
const fastifyGlue = await load("fastify.ts");
const honoGlue = await load("hono.ts");
const nextHelper = await load("next.ts");
/* eslint-enable @typescript-eslint/no-explicit-any */

const KEY = "n".repeat(40);
let cwd: string;
beforeEach(async () => {
  vi.stubEnv("EZ_WORKBENCH_SANDBOX_KEY", KEY);
  vi.stubEnv("NODE_ENV", "test");
  clearAppCatalogCache();
  cwd = await fs.mkdtemp(path.join(os.tmpdir(), "ez-wb-tpl-"));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(cwd, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const challenge = "cd".repeat(16);
const signed = (method = "GET", body?: string) =>
  new Request(`http://127.0.0.1/.well-known/ez-workbench/actions/me?challenge=${challenge}`, {
    method,
    headers: {
      "x-ez-workbench-client": createHmac("sha256", KEY)
        .update(`ez-workbench:v2:client:${challenge}`)
        .digest("hex"),
    },
    body,
  });

type Ctx = { native: unknown; session: { name: string }; setCookie(cookie: string): void };
type Req = IncomingMessage & { user?: { name: string }; session?: object; login?: unknown };

describe("Express/Passport-style middleware auth through ctx.native", () => {
  it("resolves req.user, signs in with the app's own req.login and keeps its session cookie", async () => {
    // Fake express-session + passport, mounted BEFORE Workbench; fake csurf mounted AFTER it.
    const sessions = new Map<string, { user?: { name: string } }>();
    let next = 0;
    const sessionMiddleware = (req: Req, res: ServerResponse) => {
      const sid = /connect\.sid=([^;]+)/.exec(req.headers.cookie ?? "")?.[1];
      const session = (sid && sessions.get(sid)) || {};
      req.session = session;
      req.user = session.user;
      req.login = (user: { name: string }, done: (error?: unknown) => void) => {
        const fresh = `s${++next}`; // passport regenerates the session on login
        sessions.set(fresh, { user });
        req.user = user;
        res.setHeader("set-cookie", [`connect.sid=${fresh}; Path=/; HttpOnly`]);
        done();
      };
    };
    const users = new Map([["ada", "pw"]]);
    const verify = (name: string, password: string) => {
      if (users.get(name) !== password)
        throw new runtime.WorkbenchError("unauthorized", "Incorrect username or password.");
      return { name };
    };
    const workbench = runtime.createWorkbench({
      app: "todos",
      resolveSession: (_request: Request, native: unknown) =>
        nodeGlue.expressRequest(native)?.user ?? null,
      actions: [
        runtime.defineAction({
          name: "auth.login",
          kind: "command",
          description: "Sign in like POST /login/password.",
          input: { jsonSchema: { type: "object", required: ["username", "password"] } },
          auth: "none",
          async run(input: { username: string; password: string }, ctx: Ctx) {
            const user = verify(input.username, input.password);
            await nodeGlue.expressLogin(ctx.native, user);
            ctx.setCookie("workbench-extra=1; Path=/");
            return { user: user.name };
          },
        }),
        runtime.defineAction({
          name: "me",
          kind: "query",
          description: "Who am I, per req.user.",
          input: { jsonSchema: { type: "object" } },
          auth: "session",
          run: (_input: unknown, ctx: Ctx) => ({
            user: ctx.session.name,
            hasSession: !!nodeGlue.expressRequest(ctx.native)?.session,
          }),
        }),
      ],
    });
    const handle = nodeGlue.createNodeHandler(workbench);
    const server = createServer(async (req, res) => {
      sessionMiddleware(req as Req, res);
      if (await handle(req, res)) return;
      if (req.method === "POST") {
        res.statusCode = 403; // csurf: Workbench is mounted before it, so it never gets here
        res.end("invalid csrf token");
        return;
      }
      res.end("ok");
    });
    const url = await listen(server);
    try {
      const bad = await startWorkbenchSession({
        cwd,
        name: "x",
        url,
        login: "auth.login",
        input: { username: "ada", password: "no" },
      });
      expect(bad).toMatchObject({ ok: false, error: { code: "unauthorized" } });
      const login = await startWorkbenchSession({
        cwd,
        name: "ada",
        url,
        login: "auth.login",
        input: { username: "ada", password: "pw" },
      });
      expect(login).toMatchObject({ ok: true, cookies: ["connect.sid", "workbench-extra"] });
      const me = await callWorkbenchAction({ cwd, url, name: "me", session: "ada", input: {} });
      expect(me).toMatchObject({
        ok: true,
        proof: "direct",
        output: { user: "ada", hasSession: true },
      });
      const anon = await callWorkbenchAction({ cwd, url, name: "me", input: {} });
      expect(anon).toMatchObject({ ok: false, error: { code: "unauthorized" } });
    } finally {
      server.close();
    }
  });

  it("explains a missing req.login (glue mounted before passport)", async () => {
    await expect(nodeGlue.expressLogin({ req: {}, res: {} }, { id: 1 })).rejects.toThrow(
      /after the session and passport middleware/,
    );
    expect(nodeGlue.expressRequest(undefined)).toBeUndefined();
  });
});

describe("Fastify and Hono native objects", () => {
  const whoami = () =>
    runtime.createWorkbench({
      app: "x",
      env: { EZ_WORKBENCH_SANDBOX_KEY: KEY },
      resolveSession: (_request: Request, native: unknown) =>
        fastifyGlue.fastifyNative(native)?.request.user ??
        honoGlue.honoContext(native)?.get("user") ??
        null,
      actions: [
        runtime.defineAction({
          name: "me",
          kind: "query",
          description: "me",
          input: { jsonSchema: {} },
          auth: "session",
          run: (_input: unknown, ctx: Ctx) => ({ user: ctx.session, native: !!ctx.native }),
        }),
      ],
    });

  it("passes Fastify request/reply to resolveSession and ctx.native", async () => {
    const sent: { status?: number; body?: string } = {};
    const request = signed("POST", '{"input":{}}');
    const reply = {
      code: (status: number) => (sent.status = status),
      header: () => undefined,
      send: (body: string) => (sent.body = body),
    };
    await fastifyGlue.createFastifyHandler(whoami())(
      {
        url: new URL(request.url).pathname + new URL(request.url).search,
        method: "POST",
        headers: Object.fromEntries(request.headers),
        body: { input: {} },
        user: "fay",
      },
      reply,
    );
    expect(sent.status).toBe(200);
    expect(JSON.parse(sent.body!)).toMatchObject({
      ok: true,
      output: { user: "fay", native: true },
    });
  });

  it("passes the Hono context to resolveSession", async () => {
    const c = {
      req: { raw: signed("POST", '{"input":{}}') },
      get: (key: string) => (key === "user" ? "hana" : undefined),
    };
    const response = await whoami().fetch(c.req.raw, c);
    expect(await response.json()).toMatchObject({ ok: true, output: { user: "hana" } });
  });
});

describe("Next.js runServerAction", () => {
  const thrown = (digest: string) => () => {
    throw Object.assign(new Error(digest.split(";")[0]), { digest });
  };

  it("treats redirect() as success and returns where it went", async () => {
    expect(
      await nextHelper.runServerAction(thrown("NEXT_REDIRECT;replace;/dashboard/invoices;307;")),
    ).toEqual({
      redirectedTo: "/dashboard/invoices",
      redirectType: "replace",
    });
    expect(
      await nextHelper.runServerAction(thrown("NEXT_REDIRECT;push;/a?x=1;y=2;303;")),
    ).toMatchObject({
      redirectedTo: "/a?x=1;y=2",
    });
    expect(await nextHelper.runServerAction(async () => ({ message: "Missing fields" }))).toEqual({
      result: { message: "Missing fields" },
    });
  });

  it("maps notFound/forbidden/unauthorized and rethrows real errors", async () => {
    await expect(
      nextHelper.runServerAction(thrown("NEXT_HTTP_ERROR_FALLBACK;404")),
    ).rejects.toMatchObject({ code: "not_found" });
    await expect(nextHelper.runServerAction(thrown("NEXT_NOT_FOUND"))).rejects.toMatchObject({
      code: "not_found",
    });
    await expect(
      nextHelper.runServerAction(thrown("NEXT_HTTP_ERROR_FALLBACK;403")),
    ).rejects.toMatchObject({ code: "forbidden" });
    await expect(
      nextHelper.runServerAction(thrown("NEXT_HTTP_ERROR_FALLBACK;401")),
    ).rejects.toMatchObject({ code: "unauthorized" });
    await expect(
      nextHelper.runServerAction(() => {
        throw new Error("db down");
      }),
    ).rejects.toThrow("db down");
  });

  it("builds FormData for form-bound server actions", () => {
    const form: FormData = nextHelper.toFormData({
      customerId: "c1",
      amount: 12,
      tags: ["a", "b"],
      skip: null,
    });
    expect([...form.entries()]).toEqual([
      ["customerId", "c1"],
      ["amount", "12"],
      ["tags", "a"],
      ["tags", "b"],
    ]);
  });
});
