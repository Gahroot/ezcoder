import type http from "node:http";
import { Readable } from "node:stream";
import os from "node:os";
import { describe, expect, it, vi } from "vitest";
import { handleMcpRoutes } from "./mcp-routes.js";
import type * as Mcp from "@prestyj/engine/internal/core/mcp/index.js";
import { addServer } from "@prestyj/engine/internal/core/mcp/index.js";
import { probeMcp } from "./mcp-rows.js";
import type { SessionRouteContext } from "./route-context.js";

vi.mock("./mcp-rows.js", () => ({ probeMcp: vi.fn(async () => ({ ok: true, toolCount: 0 })) }));
vi.mock("@prestyj/engine/internal/core/mcp/index.js", async (orig) => ({
  ...(await orig<typeof Mcp>()),
  addServer: vi.fn(async () => ({ ok: true })),
}));

function post(scope: string | undefined, cwd?: string): Promise<number> {
  const ctx = {
    cwd: "/fallback",
    session: { trustProject: vi.fn() },
    syncMcpServer: vi.fn(),
    trophies: { count: vi.fn() },
  } as unknown as SessionRouteContext;
  const body = { line: "claude mcp add --scope project docs -- docs-server", scope, cwd };
  const req = Readable.from([Buffer.from(JSON.stringify(body))]) as unknown as http.IncomingMessage;
  return new Promise((resolve) => {
    let status = 0;
    const res = {
      writeHead(code: number) {
        status = code;
        return this;
      },
      end() {
        resolve(status);
      },
    } as unknown as http.ServerResponse;
    handleMcpRoutes(ctx, req, res, "/mcp/add", "POST");
  });
}

describe("POST /mcp/add", () => {
  it("rejects conflicting scopes and missing targets before probing or writing", async () => {
    expect(await post("global", os.tmpdir())).toBe(400);
    expect(await post("project", " ")).toBe(400);
    expect(probeMcp).not.toHaveBeenCalled();
    expect(addServer).not.toHaveBeenCalled();
  });
  it("saves to the chosen project rather than the window cwd", async () => {
    expect(await post("project", os.tmpdir())).toBe(200);
    expect(await post(undefined, os.tmpdir())).toBe(200);
    expect(addServer).toHaveBeenCalledWith(
      expect.objectContaining({ name: "docs" }),
      "project",
      os.tmpdir(),
      true,
    );
  });
});
