import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  compactWorkbenchResult,
  parseWorkbenchCatalog,
  runWorkbenchBatch,
  workbenchOrigin,
} from "./run.js";

const origin = "http://127.0.0.1:5173";
const mocks = vi.hoisted(() => ({
  url: vi.fn(),
  goto: vi.fn(),
  click: vi.fn(),
  waitFor: vi.fn(),
  evaluate: vi.fn(),
  fetch: vi.fn(),
  dispose: vi.fn(),
  page: vi.fn(),
  shutdown: vi.fn(),
  configure: vi.fn(),
  screenshot: vi.fn(),
  newSince: vi.fn(),
}));

vi.mock("../tools/browser-session.js", () => ({
  BrowserManager: class {
    constructor(options: unknown) {
      mocks.configure(options);
    }
    page = mocks.page;
    shutdown = mocks.shutdown;
    newSince = mocks.newSince;
  },
}));

const open = { op: "open", path: "/" };
const click = { op: "click", target: { role: "button", name: "Calculate" } };
const assertion = { op: "assert", target: { role: "status" } };
const catalog = parseWorkbenchCatalog({
  version: 1,
  actions: { calculate: click },
  fixtures: { synthetic: { prefs: "{}" } },
  domain: { calculate: { method: "POST", path: "/calculate" } },
});
function run(steps: unknown[], allowDirect = false) {
  return runWorkbenchBatch({ url: origin, input: { steps }, catalog, allowDirect });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.url.mockReturnValue(origin + "/");
  mocks.goto.mockResolvedValue({ status: () => 200 });
  mocks.fetch.mockResolvedValue({ status: () => 200, ok: () => true, dispose: mocks.dispose });
  mocks.newSince.mockReturnValue({ problems: ["synthetic console error"] });
  mocks.page.mockResolvedValue({
    screenshot: mocks.screenshot,
    url: mocks.url,
    goto: mocks.goto,
    getByRole: () => ({ click: mocks.click, waitFor: mocks.waitFor }),
    evaluate: mocks.evaluate,
    request: { fetch: mocks.fetch },
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("Workbench batch evidence", () => {
  it("runs catalog actions on actual browser locators and requires a later assertion", async () => {
    const action = { op: "action", name: "calculate" };
    const result = await run([open, action, assertion]);
    expect(result).toMatchObject({ ok: true, proof: "ui-journey" });
    expect(mocks.click).toHaveBeenCalledOnce();
    expect(mocks.waitFor).toHaveBeenCalledWith({ state: "visible", timeout: 5000 });
    expect(mocks.evaluate).not.toHaveBeenCalled();
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect((await run([open, assertion, action])).proof).not.toBe("ui-journey");
  });

  it("stops at the failed visible assertion and closes the session", async () => {
    mocks.waitFor.mockRejectedValue(new Error("Result is not visible"));
    const result = await run([open, click, assertion, click]);
    expect(result).toMatchObject({ ok: false, proof: "failed" });
    expect(result.steps.map((step) => step.ok)).toEqual([true, true, false]);
    expect(compactWorkbenchResult(result)).toMatchObject({
      ok: false,
      proof: "failed",
      steps: 3,
      observations: expect.arrayContaining([
        {
          step: 3,
          op: "assert",
          evidence: "ui",
          error: expect.stringContaining("Result is not visible"),
        },
      ]),
    });
    expect(mocks.click).toHaveBeenCalledOnce();
    expect(mocks.shutdown).toHaveBeenCalledOnce();
  });

  it("keeps UI proof when reopening the record, but requires a fresh assertion", async () => {
    expect((await run([open, click, open, assertion])).proof).toBe("ui-journey");
    expect((await run([open, click, assertion, open])).proof).toBe("ui-assertion");
  });

  it("captures requested failure evidence before closing without running remaining actions", async () => {
    const os = await import("node:os");
    const fs = await import("node:fs/promises");
    const path = await import("node:path");
    const artifactRoot = await fs.mkdtemp(path.join(os.tmpdir(), "ez-workbench-test-"));
    try {
      mocks.waitFor.mockRejectedValue(new Error("Missing result"));
      const opts = {
        url: origin,
        artifactRoot,
        input: {
          steps: [open, click, assertion, click, { op: "diagnostics" }, { op: "screenshot" }],
        },
      };
      const result = await runWorkbenchBatch(opts);
      expect(compactWorkbenchResult(result)).toMatchObject({
        ok: false,
        proof: "failed",
        failureEvidence: {
          screenshot: { path: expect.stringContaining("failure-3.png") },
          diagnostics: ["synthetic console error"],
        },
      });
      expect(mocks.click).toHaveBeenCalledOnce();
      expect(mocks.screenshot.mock.invocationCallOrder[0]).toBeLessThan(
        mocks.shutdown.mock.invocationCallOrder[0]!,
      );
      mocks.screenshot.mockRejectedValue(new Error("Page closed"));
      const denied = await runWorkbenchBatch(opts);
      expect(denied.steps.at(-1)?.error).toContain("Missing result");
      expect(denied.failureEvidence?.screenshotError).toBeDefined();
    } finally {
      await fs.rm(artifactRoot, { recursive: true, force: true });
    }
  });

  it("does not silently accept a native confirmation dialog or count the journey", async () => {
    const dismiss = vi.fn().mockResolvedValue(undefined);
    mocks.click.mockImplementation(async () => {
      const options = mocks.configure.mock.calls[0]?.[0] as {
        handleDialog: (dialog: unknown) => Promise<void>;
      };
      await options.handleDialog({ type: () => "confirm", dismiss });
    });
    const result = await run([open, click, assertion]);
    expect(dismiss).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ ok: false, proof: "failed" });
    expect(result.steps.at(-1)?.error).toContain("confirm dialog was dismissed");
    expect(mocks.waitFor).not.toHaveBeenCalled();
  });

  it("validates every step before a browser opens, including same-origin paths", async () => {
    await expect(run([open, click, { op: "open", path: "/\\example.com" }])).rejects.toThrow(
      "origin",
    );
    await expect(run([open, click, { op: "action", name: "toString" }])).rejects.toThrow("Unknown");
    await expect(run([open, { op: "evaluate", expr: "hello" }])).rejects.toThrow();
    expect(mocks.page).not.toHaveBeenCalled();
    expect(() => workbenchOrigin("https://example.com")).toThrow("loopback");
  });

  it("does not count a subsequent visible assertion as independent proof after a fixture", async () => {
    const fixture = { op: "fixture", name: "synthetic" };
    await expect(run([open, fixture])).rejects.toThrow("--allow-direct");
    expect(mocks.page).not.toHaveBeenCalled();
    expect((await run([open, fixture, click, assertion], true)).proof).toBe("direct-assisted");
    expect(mocks.evaluate).toHaveBeenCalledOnce();
  });

  it("fails closed for unattested domain actions, even on loopback", async () => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("EZ_WORKBENCH_SANDBOX_KEY", "fixture-key-0123456789-fixture-key");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 200 })),
    );
    await expect(run([open, { op: "domain", name: "calculate" }], true)).rejects.toThrow("attest");
    expect(mocks.page).not.toHaveBeenCalled();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("allows a correctly attested sandbox API without redirects and labels it direct", async () => {
    const key = "fixture-key-0123456789-fixture-key";
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("EZ_WORKBENCH_SANDBOX_KEY", key);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: URL) => {
        const challenge = url.searchParams.get("challenge");
        const proof = createHmac("sha256", key)
          .update(`ez-workbench:v1:${challenge}`)
          .digest("hex");
        return new Response(null, { headers: { "x-ez-workbench-sandbox": proof } });
      }),
    );
    const payload = { amount: 25 };
    const result = await run(
      [open, { op: "domain", name: "calculate", data: payload }, assertion],
      true,
    );
    expect(result).toMatchObject({ ok: true, proof: "direct-assisted" });
    expect(mocks.fetch).toHaveBeenCalledWith(`${origin}/calculate`, {
      method: "POST",
      data: payload,
      maxRedirects: 0,
      timeout: 5000,
    });
    expect(mocks.dispose).toHaveBeenCalledOnce();
  });
});
