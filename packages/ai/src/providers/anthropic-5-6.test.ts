import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { stream } from "../stream.js";
import type { StreamOptions } from "../types.js";

vi.mock("../claude-code-version.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getClaudeCliUserAgent: vi.fn(async () => "claude-cli/2.1.999 (external, cli)"),
}));

interface Captured {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

function sse(model: string): Response {
  const events = [
    {
      type: "message_start",
      message: {
        id: "msg_1",
        type: "message",
        role: "assistant",
        model,
        content: [],
        stop_reason: null,
        usage: { input_tokens: 10, output_tokens: 1 },
      },
    },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2 } },
    { type: "message_stop" },
  ];
  const text = events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
  return new Response(text, { status: 200, headers: { "content-type": "text/event-stream" } });
}

// Offline: a stub fetch records exactly what goes on the wire; nothing leaves the machine.
async function send(
  model: string,
  extra: Partial<StreamOptions> = {},
): Promise<{ captured: Captured; text: string }> {
  let captured: Captured | undefined;
  const fetch: typeof globalThis.fetch = async (url, init) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
    captured = { url: String(url), headers, body: JSON.parse(String(init?.body)) };
    return sse(model);
  };
  const result = stream({
    provider: "anthropic",
    model,
    apiKey: "sk-ant-test",
    messages: [{ role: "user", content: "hi" }],
    tools: [
      { name: "read", description: "Read a file", parameters: z.object({ path: z.string() }) },
    ],
    fetch,
    ...extra,
  } as StreamOptions);
  for await (const _ of result) {
    /* drain */
  }
  const response = await result.response;
  const content = response.message.content;
  const text =
    typeof content === "string"
      ? content
      : content.map((p) => (p.type === "text" ? p.text : "")).join("");
  return { captured: captured!, text };
}

describe.each(["claude-opus-5-6", "claude-sonnet-5-6"])("%s on the wire", (model) => {
  it("sends the exact model id with adaptive thinking and the chosen effort", async () => {
    const { captured, text } = await send(model, { thinking: "xhigh", temperature: 0.4 });
    expect(text).toBe("ok");
    expect(captured.url).toBe("https://api.anthropic.com/v1/messages");
    expect(captured.body.model).toBe(model);
    expect(captured.body.thinking).toEqual({ type: "adaptive", display: "omitted" });
    expect(captured.body.output_config).toEqual({ effort: "xhigh" });
    // Thinking budgets and sampling parameters are rejected on 5.6.
    expect(JSON.stringify(captured.body)).not.toContain("budget_tokens");
    expect(captured.body.temperature).toBeUndefined();
    expect(captured.body.top_p).toBeUndefined();
    expect(captured.body.top_k).toBeUndefined();
    // Interleaved thinking is built in; no fast mode is requested.
    expect(captured.headers["anthropic-beta"] ?? "").not.toContain("interleaved-thinking");
    expect(captured.body.speed).toBeUndefined();
    // Same credential routing as the 5.5 models the user already runs.
    const baseline = (await send("claude-sonnet-5-5", { thinking: "xhigh" })).captured;
    expect(captured.headers.authorization).toBe(baseline.headers.authorization);
    expect(captured.headers["x-api-key"]).toBe(baseline.headers["x-api-key"]);
    expect(captured.headers["anthropic-beta"]).toBe(baseline.headers["anthropic-beta"]);
  });

  it("sends max effort and omits thinking entirely when it is off", async () => {
    expect((await send(model, { thinking: "max" })).captured.body.output_config).toEqual({
      effort: "max",
    });
    const off = (await send(model)).captured.body;
    expect(off.thinking).toBeUndefined();
    expect(off.output_config).toBeUndefined();
  });

  it("never forces a tool, which 5.6 rejects", async () => {
    const { captured } = await send(model, { thinking: "medium", toolChoice: "required" });
    expect(captured.body.tool_choice).toEqual({ type: "auto" });
  });

  it("routes a Claude sign-in token as a bearer with the Claude Code identity", async () => {
    const { captured } = await send(model, { apiKey: "sk-ant-oat-test", thinking: "low" });
    expect(captured.body.model).toBe(model);
    expect(captured.headers.authorization).toBe("Bearer sk-ant-oat-test");
    expect(captured.headers["x-api-key"]).toBeUndefined();
    expect(captured.headers["anthropic-beta"]).toContain("oauth-2025-04-20");
  });
});
