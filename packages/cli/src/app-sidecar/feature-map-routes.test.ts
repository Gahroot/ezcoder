import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FeatureMapSnapshot } from "@prestyj/protocol";
import { handleFeatureMapRoutes, type FeatureMapFixDeps } from "./feature-map-routes.js";
import type { FeatureMapHandle } from "./feature-map-watch.js";

let server: http.Server | null = null;
afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = null;
});

const SNAP = { state: "none", features: [] } as unknown as FeatureMapSnapshot;

async function serve(
  handle: FeatureMapHandle | null,
  fix: FeatureMapFixDeps | null = null,
): Promise<(url: string, init?: RequestInit) => Promise<{ status: number; json: unknown }>> {
  server = http.createServer((req, res) => {
    if (!handleFeatureMapRoutes(handle, req, res, req.url ?? "", req.method ?? "GET", fix)) {
      res.writeHead(418);
      res.end("{}");
    }
  });
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return async (url, init) => {
    const res = await fetch(`http://127.0.0.1:${port}${url}`, init);
    return { status: res.status, json: await res.json() };
  };
}

function handle(): FeatureMapHandle {
  return {
    snapshot: vi.fn(async () => SNAP),
    act: vi.fn(async (_f: string, a: string) => a === "split:a.ts"),
    noteToolStart: vi.fn(),
    noteToolEnd: vi.fn(),
    runEnded: vi.fn(),
    refresh: vi.fn(async () => SNAP),
    release: vi.fn(),
  };
}

describe("feature map routes", () => {
  it("serves the snapshot and notes actions", async () => {
    const h = handle();
    const call = await serve(h);
    expect(await call("/feature-map")).toEqual({ status: 200, json: SNAP });
    const act = (body: unknown) =>
      call("/feature-map/act", { method: "POST", body: JSON.stringify(body) });
    expect(await act({ featureId: "core", actionId: "split:a.ts" })).toEqual({
      status: 200,
      json: { ok: true },
    });
    expect(await act({ featureId: "core", actionId: "gone" })).toEqual({
      status: 200,
      json: { ok: false },
    });
    expect((await act({ featureId: "core" })).status).toBe(400);
    expect(h.act).toHaveBeenCalledTimes(2);
    expect((await call("/feature-map", { method: "DELETE" })).status).toBe(405);
    expect((await call("/other")).status).toBe(418);
  });

  it("is missing outside code windows", async () => {
    const call = await serve(null);
    expect((await call("/feature-map")).status).toBe(404);
  });
});

const READY = {
  state: "ready",
  features: [
    {
      id: "core",
      actions: [{ id: "split:a.ts", subject: "a.ts", ask: "Split a.ts into smaller files" }],
    },
  ],
} as unknown as FeatureMapSnapshot;

function fixDeps(over: Partial<FeatureMapFixDeps> = {}): FeatureMapFixDeps {
  return {
    cwd: () => "/work/shop",
    provider: () => "anthropic",
    pickNode: vi.fn(async () => "groot-pc"),
    spawn: vi.fn(async () => ({ agent_id: "agent-1" })),
    busy: async () => null,
    ...over,
  };
}

describe("feature map fix on the fleet", () => {
  const fixCall = async (h: FeatureMapHandle, deps: FeatureMapFixDeps, actionId = "split:a.ts") => {
    const call = await serve(h, deps);
    return call("/feature-map/fix", {
      method: "POST",
      body: JSON.stringify({ featureId: "core", actionId }),
    });
  };
  const ready = (): FeatureMapHandle => ({ ...handle(), snapshot: vi.fn(async () => READY) });

  it("runs on a free node in the project folder and notes the action", async () => {
    const h = ready();
    const deps = fixDeps();
    expect(await fixCall(h, deps)).toEqual({
      status: 200,
      json: { ran: "fleet", node: "groot-pc", agentId: "agent-1" },
    });
    expect(deps.pickNode).toHaveBeenCalledWith("/work/shop", "anthropic");
    expect(deps.spawn).toHaveBeenCalledWith("Fix: a.ts", "Split a.ts into smaller files", {
      machine: "groot-pc",
      cwd: "/work/shop",
    });
    expect(h.act).toHaveBeenCalledWith("core", "split:a.ts");
  });

  it("answers local and starts nothing without a free node", async () => {
    const h = ready();
    const deps = fixDeps({ pickNode: vi.fn(async () => undefined) });
    expect(await fixCall(h, deps)).toEqual({ status: 200, json: { ran: "local" } });
    expect(deps.spawn).not.toHaveBeenCalled();
    expect(h.act).not.toHaveBeenCalled();
  });

  it("answers local when the node won't start the agent", async () => {
    const h = ready();
    const deps = fixDeps({
      spawn: vi.fn(async () => {
        throw new Error("node went away");
      }),
    });
    expect(await fixCall(h, deps)).toEqual({ status: 200, json: { ran: "local" } });
    expect(h.act).not.toHaveBeenCalled();
  });

  it("refuses an action that isn't on the map", async () => {
    const deps = fixDeps();
    expect((await fixCall(ready(), deps, "gone")).status).toBe(404);
    expect(deps.pickNode).not.toHaveBeenCalled();
  });

  it("refuses while Fix all is running", async () => {
    const deps = fixDeps({ busy: async () => "Fix all is working on this project." });
    expect(await fixCall(ready(), deps)).toEqual({
      status: 409,
      json: { error: "Fix all is working on this project." },
    });
    expect(deps.spawn).not.toHaveBeenCalled();
  });
});
