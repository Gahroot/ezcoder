// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";

vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({ label: "main", setTitle: vi.fn() }),
}));

import { hasModelSource } from "./agent";

afterEach(() => clearMocks());

function respond(payload: unknown, cached: unknown[] = [], scanned: unknown[] = []) {
  const invoke = vi.fn((command) => {
    if (command === "app_auth_status") return payload;
    if (command === "sidecar_port") return 63312;
    if (command === "agent_local") return { endpoints: cached };
    if (command === "agent_local_scan") return { endpoints: scanned };
    throw new Error(`unexpected command ${command}`);
  });
  mockIPC(invoke);
  return invoke;
}

const endpoint = (reachable: boolean, supportsTools: boolean) => ({
  reachable,
  models: [{ supportsTools }],
});

const anthropic = (connected: boolean): Record<string, unknown> => ({
  value: "anthropic",
  label: "Anthropic",
  description: "",
  methods: ["oauth"],
  connected,
  connectedMethods: connected ? ["oauth"] : [],
});

describe("hasModelSource", () => {
  it("counts a reachable tool-capable local model without cloud credentials", async () => {
    const invoke = respond({ providers: [anthropic(false)] }, [endpoint(true, true)]);
    expect(await hasModelSource()).toBe(true);
    expect(invoke).not.toHaveBeenCalledWith("agent_local_scan", expect.anything());
  });

  it("looks for a newly started local server after an empty scan", async () => {
    respond({ providers: [anthropic(false)] }, [], [endpoint(true, true)]);
    expect(await hasModelSource()).toBe(true);
  });

  it("counts a connected provider without needing the sidecar", async () => {
    const invoke = respond({ providers: [anthropic(true)], localConnected: false });
    expect(await hasModelSource()).toBe(true);
    expect(invoke.mock.calls.map(([command]) => command)).toEqual(["app_auth_status"]);
  });

  it("does not count native local hints, tool-less models, or stopped servers", async () => {
    respond(
      { providers: [anthropic(false)], localConnected: true },
      [endpoint(true, false)],
      [endpoint(false, true)],
    );
    expect(await hasModelSource()).toBe(false);
  });
});
