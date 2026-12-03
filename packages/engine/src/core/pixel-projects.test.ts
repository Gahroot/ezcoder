import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deletePixelError } from "./pixel-projects.js";

let homeDir: string;
beforeEach(() => {
  homeDir = mkdtempSync(join(tmpdir(), "ez-pixel-projects-"));
  mkdirSync(join(homeDir, ".ezcoder"));
  writeFileSync(
    join(homeDir, ".ezcoder", "projects.json"),
    JSON.stringify({
      proj_a: { name: "A", path: "/a", secret: "fixture-a", ingestUrl: "https://a.test" },
      proj_b: { name: "B", path: "/b", secret: "fixture-b", ingestUrl: "https://b.test" },
    }),
  );
});
afterEach(() => rmSync(homeDir, { recursive: true, force: true }));

it("deletes only the requested project's row, after authenticated acknowledgement", async () => {
  const rows = new Set(["a.test", "b.test"].map((host) => `https://${host}/api/errors/err_1`));
  const fetchFn = vi.fn<typeof fetch>(async (url, init) => {
    if (
      init?.method !== "DELETE" ||
      new Headers(init.headers).get("authorization") !== "Bearer fixture-b"
    ) {
      return new Response(null, { status: 403 });
    }
    return new Response(null, { status: rows.delete(String(url)) ? 204 : 404 });
  });
  await deletePixelError({ errorId: "err_1", projectId: "proj_b" }, { homeDir, fetchFn });
  expect(fetchFn).toHaveBeenCalledExactlyOnceWith(
    "https://b.test/api/errors/err_1",
    expect.objectContaining({ redirect: "error" }),
  );
  expect([...rows]).toEqual(["https://a.test/api/errors/err_1"]);
});

it("reports the failed delete rather than acknowledging it", async () => {
  const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 403 }));
  await expect(
    deletePixelError({ errorId: "err_1", projectId: "proj_a" }, { homeDir, fetchFn }),
  ).rejects.toThrow(/403/);
});
