import type http from "node:http";
import { describe, expect, it } from "vitest";
import {
  ProcessTableCache,
  type ProcessRow,
} from "@prestyj/engine/internal/core/session-resources.js";
import {
  buildResources,
  handleResourceRoutes,
  type ResourceDeps,
  type ResourceSessionSource,
  type ResourcesPayload,
} from "./resource-routes.js";

const GB = 1024 ** 3;
const row = (pid: number, ppid: number, gb: number, command: string): ProcessRow => ({
  pid,
  ppid,
  rssBytes: gb * GB,
  command,
});

const ROWS = [
  row(100, 1, 0.5, "/usr/bin/node"),
  row(200, 100, 0.25, "zsh"),
  row(201, 200, 2, "/usr/local/bin/node"),
  row(300, 100, 0.5, "chrome-headless-shell"),
  row(301, 300, 0.25, "chrome-headless-shell"),
  row(302, 300, 0.125, "chrome-headless-shell"),
  row(303, 300, 0.0625, "chrome-headless-shell"),
];

function source(id: string, cwd: string, pids: number[]): ResourceSessionSource {
  return { id, cwd, session: { resourceRootPids: () => pids } } as unknown as ResourceSessionSource;
}

const sessions = new Map([
  ["a", source("a", "/home/u/light", [300])],
  ["b", source("b", "/home/u/heavy", [200])],
  ["c", source("c", "/home/u/idle", [])],
]);

function deps(rows: ProcessRow[] | "unavailable", free = 8 * GB): ResourceDeps {
  return {
    table: new ProcessTableCache(async () => rows),
    totalMemory: () => 32 * GB,
    availableMemory: () => free,
    daemonPid: 100,
    daemonRss: () => 0.1 * GB,
  };
}

function get(
  d: ResourceDeps,
  url = "/resources",
  session?: string,
): Promise<{ status: number; body: ResourcesPayload } | false> {
  return new Promise((resolve) => {
    let status = 0;
    const res = {
      destroyed: false,
      writeHead(code: number) {
        status = code;
        return this;
      },
      end(payload: string) {
        resolve({ status, body: JSON.parse(payload) as ResourcesPayload });
      },
    };
    const req = { headers: session ? { "x-ez-session": session } : {} } as http.IncomingMessage;
    const handled = handleResourceRoutes(
      sessions,
      req,
      res as unknown as http.ServerResponse,
      url,
      "GET",
      d,
    );
    if (!handled) resolve(false);
  });
}

describe("GET /resources", () => {
  it("lists every session heaviest first with its top 3 processes", async () => {
    const reply = await get(deps(ROWS), "/resources", "a");
    expect(reply).not.toBe(false);
    if (!reply) return;
    expect(reply.status).toBe(200);
    const body = reply.body;
    expect(body.available).toBe(true);
    expect(body.currentSessionId).toBe("a");
    expect(body.daemon).toEqual({ pid: 100, memoryGb: 0.5 });
    expect(body.machine).toEqual({ totalGb: 32, availableGb: 8, availablePercent: 25, low: false });
    expect(body.sessions.map((s) => [s.id, s.memoryGb, s.current])).toEqual([
      ["b", 2.25, false],
      ["a", 0.938, true],
      ["c", 0, false],
    ]);
    expect(body.sessions[0]).toMatchObject({ project: "heavy", cwd: "/home/u/heavy" });
    expect(body.sessions[1]?.processCount).toBe(4);
    expect(body.sessions[1]?.top).toEqual([
      { name: "chrome-headless-shell", memoryGb: 0.5 },
      { name: "chrome-headless-shell", memoryGb: 0.25 },
      { name: "chrome-headless-shell", memoryGb: 0.125 },
    ]);
  });

  it("flags a machine under 15% free", async () => {
    const reply = await get(deps(ROWS, 4 * GB));
    expect(reply && reply.body.machine.low).toBe(true);
  });

  it("reports unavailable memory without failing", async () => {
    const reply = await get(deps("unavailable"));
    if (!reply) throw new Error("not handled");
    expect(reply.status).toBe(200);
    expect(reply.body.available).toBe(false);
    expect(reply.body.daemon.memoryGb).toBe(0.1);
    expect(reply.body.sessions.every((s) => s.memoryGb === null && s.top.length === 0)).toBe(true);
  });

  it("ignores other routes", async () => {
    expect(await get(deps(ROWS), "/resources/x")).toBe(false);
  });

  it("counts nothing for a session that throws mid-dispose", () => {
    const broken = {
      id: "z",
      cwd: "/p",
      session: {
        resourceRootPids: () => {
          throw new Error("disposed");
        },
      },
    } as unknown as ResourceSessionSource;
    const out = buildResources([broken], ROWS, null, deps(ROWS));
    expect(out.sessions[0]?.memoryGb).toBe(0);
  });
});
