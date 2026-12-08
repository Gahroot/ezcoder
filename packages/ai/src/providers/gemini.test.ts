import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { isCodeAssistLicenseRequired, streamGemini } from "./gemini.js";
import { formatError, isUsageLimitError } from "../errors.js";

const originalFetch = globalThis.fetch;
const originalCodeAssistEndpoint = process.env.CODE_ASSIST_ENDPOINT;
const originalCodeAssistApiVersion = process.env.CODE_ASSIST_API_VERSION;

describe("streamGemini", () => {
  afterEach(() => {
    vi.useRealTimers();
    globalThis.fetch = originalFetch;
    if (originalCodeAssistEndpoint === undefined) {
      delete process.env.CODE_ASSIST_ENDPOINT;
    } else {
      process.env.CODE_ASSIST_ENDPOINT = originalCodeAssistEndpoint;
    }
    if (originalCodeAssistApiVersion === undefined) {
      delete process.env.CODE_ASSIST_API_VERSION;
    } else {
      process.env.CODE_ASSIST_API_VERSION = originalCodeAssistApiVersion;
    }
    vi.restoreAllMocks();
  });

  it.each(["gemini-3-flash-preview", "gemini-3.8-flash", "gemini-3.5-flash-lite"])(
    "wires %s with tools, output cap, and Ultra clamped to high",
    async (model) => {
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            response: {
              candidates: [{ content: { parts: [{ text: "ok" }] }, finishReason: "STOP" }],
              usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 2, totalTokenCount: 12 },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
      globalThis.fetch = fetchMock;

      const result = streamGemini({
        provider: "gemini",
        model,
        projectId: "test-project",
        apiKey: "access-token",
        streaming: false,
        maxTokens: 65_536,
        messages: [
          { role: "system", content: "system" },
          {
            role: "assistant",
            content: [{ type: "tool_call", id: "call_1", name: "bash", args: { command: "pwd" } }],
          },
          {
            role: "tool",
            content: [{ type: "tool_result", toolCallId: "call_1", content: "done" }],
          },
          { role: "user", content: "hi" },
        ],
        tools: [
          {
            name: "bash",
            description: "Run a command",
            parameters: z.object({ command: z.string() }),
          },
        ],
        toolChoice: "auto",
        thinking: "ultra",
        promptCacheKey: "ezcoder:test-session",
      });

      await result.response;

      expect(fetchMock).toHaveBeenCalledOnce();
      const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
      expect(url.toString()).toBe("https://cloudcode-pa.googleapis.com/v1internal:generateContent");
      expect(init.headers).toMatchObject({
        Authorization: "Bearer access-token",
        "Content-Type": "application/json",
        "User-Agent": "google-gemini-cli",
        "X-Goog-Api-Client": "gemini-cli/0.0.0",
      });
      expect(JSON.parse(init.body as string)).toMatchObject({
        model,
        project: "test-project",
        request: {
          systemInstruction: { parts: [{ text: "system" }] },
          contents: [
            {
              role: "model",
              parts: [
                {
                  functionCall: { id: "call_1", name: "bash", args: { command: "pwd" } },
                  thoughtSignature: "skip_thought_signature_validator",
                },
              ],
            },
            {
              role: "user",
              parts: [
                {
                  functionResponse: {
                    id: "call_1",
                    name: "bash",
                    response: { content: "done" },
                  },
                },
              ],
            },
            { role: "user", parts: [{ text: "hi" }] },
          ],
          tools: [
            {
              functionDeclarations: [
                {
                  name: "bash",
                  description: "Run a command",
                },
              ],
            },
          ],
          toolConfig: { functionCallingConfig: { mode: "AUTO" } },
          generationConfig: {
            maxOutputTokens: 65_536,
            thinkingConfig: { includeThoughts: true, thinkingLevel: "HIGH" },
          },
          session_id: "ezcoder:test-session",
        },
      });
    },
  );

  // Gemini 3 and later take a thinking level (Ultra clamps to HIGH); 2.5 takes a token budget.
  it.each([
    ["gemini-4-hydrogen", "ultra", { includeThoughts: true, thinkingLevel: "HIGH" }],
    ["gemini-4-carbon", "medium", { includeThoughts: true, thinkingLevel: "MEDIUM" }],
    ["gemini-2.5-flash", "medium", { includeThoughts: true, thinkingBudget: 8_192 }],
  ] as const)("sends %s at %s the thinking control it takes", async (model, thinking, config) => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: "ok" }] }, finishReason: "STOP" }],
          usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    globalThis.fetch = fetchMock;

    await streamGemini({
      provider: "gemini",
      model,
      apiKey: "access-token",
      // The AI Studio key route: Code Assist sign-in only serves its own model list.
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      streaming: false,
      messages: [{ role: "user", content: "hi" }],
      thinking,
    }).response;

    const [, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(JSON.parse(init.body as string).generationConfig.thinkingConfig).toEqual(config);
  });

  it("merges providerOptions into the generate request without overriding core fields", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          response: {
            candidates: [{ content: { parts: [{ text: "ok" }] }, finishReason: "STOP" }],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    globalThis.fetch = fetchMock;

    const result = streamGemini({
      provider: "gemini",
      model: "gemini-3-flash-preview",
      projectId: "test-project",
      apiKey: "access-token",
      streaming: false,
      messages: [{ role: "user", content: "hi" }],
      providerOptions: {
        safetySettings: [{ category: "HARM_CATEGORY_HARASSMENT", threshold: "BLOCK_NONE" }],
        contents: [],
      },
    });
    await result.response;

    const [, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    const body = JSON.parse(init.body as string) as { request: Record<string, unknown> };
    expect(body.request.safetySettings).toEqual([
      { category: "HARM_CATEGORY_HARASSMENT", threshold: "BLOCK_NONE" },
    ]);
    expect(body.request.contents).toEqual([{ role: "user", parts: [{ text: "hi" }] }]);
  });

  it("rewrites exclusive bounds Gemini rejects into inclusive ones", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          response: {
            candidates: [{ content: { parts: [{ text: "ok" }] }, finishReason: "STOP" }],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    globalThis.fetch = fetchMock;

    const result = streamGemini({
      provider: "gemini",
      model: "gemini-3.8-flash",
      projectId: "test-project",
      apiKey: "access-token",
      streaming: false,
      messages: [{ role: "user", content: "hi" }],
      tools: [
        {
          name: "web_fetch",
          description: "Fetch",
          // .positive() → exclusiveMinimum: 0, which Gemini answers with a 400
          // that fails every request carrying this tool.
          parameters: z.object({
            follow: z.number().int().positive().optional(),
            ratio: z.number().lt(1).optional(),
          }),
        },
      ],
    });
    await result.response;

    const [, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    const body = init.body as string;
    expect(body).not.toContain("exclusiveMinimum");
    expect(body).not.toContain("exclusiveMaximum");
    const props = (
      JSON.parse(body) as {
        request: {
          tools: [
            { functionDeclarations: [{ parameters: { properties: Record<string, object> } }] },
          ];
        };
      }
    ).request.tools[0].functionDeclarations[0].parameters.properties;
    expect(props.follow).toMatchObject({ type: "integer", minimum: 1 });
    expect(props.ratio).toMatchObject({ type: "number", maximum: 1 });
  });

  it("delivers tool-result video as an inlineData part (read on a .mp4)", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          response: {
            candidates: [{ content: { parts: [{ text: "ok" }] }, finishReason: "STOP" }],
            usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 2, totalTokenCount: 12 },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    globalThis.fetch = fetchMock;

    const result = streamGemini({
      provider: "gemini",
      model: "gemini-3-flash-preview",
      projectId: "test-project",
      apiKey: "access-token",
      streaming: false,
      messages: [
        {
          role: "assistant",
          content: [
            { type: "tool_call", id: "call_v", name: "read", args: { file_path: "c.mp4" } },
          ],
        },
        {
          role: "tool",
          content: [
            {
              type: "tool_result",
              toolCallId: "call_v",
              content: [
                { type: "text", text: "Read video file c.mp4 [video/mp4]" },
                { type: "video", mediaType: "video/mp4", data: "QUJD" },
              ],
            },
          ],
        },
      ],
    });

    await result.response;

    const [, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    const body = JSON.parse(init.body as string) as {
      request: { contents: Array<{ role: string; parts: unknown[] }> };
    };
    const toolTurn = body.request.contents.find((c) => c.role === "user");
    // functionResponse carries the text marker; the video rides as inlineData.
    expect(toolTurn?.parts).toContainEqual({
      inlineData: { mimeType: "video/mp4", data: "QUJD" },
    });
  });

  it("still sends Code Assist requests for Code Assist-only preview models", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          response: {
            candidates: [{ content: { parts: [{ text: "ok" }] }, finishReason: "STOP" }],
            usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 2, totalTokenCount: 12 },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    globalThis.fetch = fetchMock;

    const result = streamGemini({
      provider: "gemini",
      model: "gemini-3-flash-preview",
      projectId: "test-project",
      apiKey: "access-token",
      streaming: false,
      messages: [{ role: "user", content: "hi" }],
    });

    await result.response;

    const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(url.toString()).toBe("https://cloudcode-pa.googleapis.com/v1internal:generateContent");
    expect(init.headers).toMatchObject({
      Authorization: "Bearer access-token",
      "User-Agent": "google-gemini-cli",
      "X-Goog-Api-Client": "gemini-cli/0.0.0",
    });
    expect(JSON.parse(init.body as string)).toMatchObject({
      model: "gemini-3-flash-preview",
      project: "test-project",
      request: { contents: [{ role: "user", parts: [{ text: "hi" }] }] },
    });
  });

  it("honors Gemini CLI Code Assist endpoint overrides", async () => {
    process.env.CODE_ASSIST_ENDPOINT = "https://code-assist.example.test";
    process.env.CODE_ASSIST_API_VERSION = "v2test";
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          response: {
            candidates: [{ content: { parts: [{ text: "ok" }] }, finishReason: "STOP" }],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    globalThis.fetch = fetchMock;

    const result = streamGemini({
      provider: "gemini",
      model: "gemini-3-flash-preview",
      projectId: "test-project",
      apiKey: "access-token",
      streaming: false,
      messages: [{ role: "user", content: "hi" }],
    });

    await result.response;

    const [url] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(url.toString()).toBe("https://code-assist.example.test/v2test:generateContent");
  });

  it("retries non-streaming Code Assist requests on upstream retryable statuses", async () => {
    vi.useFakeTimers();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("rate limited", { status: 429 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            response: {
              candidates: [{ content: { parts: [{ text: "ok" }] }, finishReason: "STOP" }],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    globalThis.fetch = fetchMock;

    const result = streamGemini({
      provider: "gemini",
      model: "gemini-3-flash-preview",
      projectId: "test-project",
      apiKey: "access-token",
      streaming: false,
      messages: [{ role: "user", content: "hi" }],
    });

    const responsePromise = result.response;
    await vi.advanceTimersByTimeAsync(1_000);
    await responsePromise;

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("surfaces a hard quota exhaustion 429 as a usage-limit error", async () => {
    const body = JSON.stringify({
      error: {
        code: 429,
        status: "RESOURCE_EXHAUSTED",
        message: "You have exhausted your capacity on this model.",
      },
    });
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(body, { status: 429 }));

    const result = streamGemini({
      provider: "gemini",
      model: "gemini-3-flash-preview",
      projectId: "test-project",
      apiKey: "access-token",
      messages: [{ role: "user", content: "hi" }],
    });

    await expect(result.response).rejects.toThrow(/usage limit reached/i);
  });

  it("stamps resetsAt from RetryInfo.retryDelay on a transient throttle 429", async () => {
    const body = JSON.stringify({
      error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "Quota will reset shortly." },
      details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "18s" }],
    });
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(body, { status: 429 }));

    const before = Math.floor(Date.now() / 1000);
    const result = streamGemini({
      provider: "gemini",
      model: "gemini-3-flash-preview",
      projectId: "test-project",
      apiKey: "access-token",
      messages: [{ role: "user", content: "hi" }],
    });

    await result.response.then(
      () => {
        throw new Error("expected rejection");
      },
      (err: unknown) => {
        expect(err).toBeInstanceOf(Error);
        // Not a hard usage-limit error — it's retriable.
        expect((err as Error).message).not.toMatch(/usage limit reached/i);
        const resetsAt = (err as Error & { resetsAt?: number }).resetsAt;
        expect(resetsAt).toBeGreaterThanOrEqual(before + 18);
        expect(resetsAt).toBeLessThanOrEqual(before + 20);
      },
    );
  });

  it("explains unsupported Gemini OAuth models without calling paid endpoints", async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock;

    const result = streamGemini({
      provider: "gemini",
      model: "gemini-1.5-flash",
      projectId: "test-project",
      apiKey: "access-token",
      messages: [{ role: "user", content: "hi" }],
    });

    await expect(result.response).rejects.toThrow(
      'Gemini OAuth is configured to use the Gemini Code Assist subscription endpoint only. That endpoint does not currently expose model "gemini-1.5-flash".',
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("surfaces an account-gated 404 as an entitlement error with actionable guidance", async () => {
    const body = JSON.stringify({
      error: { code: 404, message: "Requested entity was not found.", status: "NOT_FOUND" },
    });

    for (const model of ["gemini-3-flash", "gemini-3.1-pro-preview"]) {
      globalThis.fetch = vi.fn().mockResolvedValue(new Response(body, { status: 404 }));
      const result = streamGemini({
        provider: "gemini",
        model,
        projectId: "test-project",
        apiKey: "access-token",
        messages: [{ role: "user", content: "hi" }],
      });

      const err = await result.response.then(
        () => {
          throw new Error("expected rejection");
        },
        (e: unknown) => e,
      );

      // The clean message names the model and frames it as an entitlement gap,
      // never the raw "Requested entity was not found" body.
      const formatted = formatError(err);
      expect(formatted.message).toMatch(/isn't entitled to/i);
      expect(formatted.message).toContain(model);
      expect(formatted.message).not.toMatch(/Requested entity was not found/i);
      // The guidance line carries the fix.
      expect(formatted.guidance).toMatch(/Gemini 3\.1 Flash Lite/i);
      expect(formatted.guidance).toMatch(/Code Assist Standard\/Enterprise/i);
    }
  });

  it("sends an AI Studio API key to the public Gemini API, not Code Assist", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          // The public API answers unwrapped (no Code Assist `response` envelope).
          candidates: [{ content: { parts: [{ text: "ok" }] }, finishReason: "STOP" }],
          usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 2, totalTokenCount: 12 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    globalThis.fetch = fetchMock;

    const result = streamGemini({
      provider: "gemini",
      // Code Assist's wire name for 3.5 Flash; the public API calls it gemini-3.5-flash.
      model: "gemini-3-flash",
      apiKey: "aistudio-key",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      promptCacheKey: "ezcoder:session-1",
      streaming: false,
      messages: [{ role: "user", content: "hi" }],
    });
    const response = await result.response;
    expect(response.message.content).toEqual([{ type: "text", text: "ok" }]);

    const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(String(url)).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash:generateContent",
    );
    const headers = init.headers as Record<string, string>;
    expect(headers["x-goog-api-key"]).toBe("aistudio-key");
    expect(headers.Authorization).toBeUndefined();
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    // Bare request: no Code Assist envelope, and no Code Assist-only session_id.
    expect(body.contents).toBeDefined();
    expect(body.request).toBeUndefined();
    expect(body.project).toBeUndefined();
    expect(body.session_id).toBeUndefined();
  });

  it("explains an invalid AI Studio key instead of dumping Google's JSON", async () => {
    // Google's real answer to a bad key (verified live, 2026-10-16).
    const body = JSON.stringify({
      error: {
        code: 400,
        message: "API key not valid. Please pass a valid API key.",
        status: "INVALID_ARGUMENT",
        details: [
          { "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "API_KEY_INVALID" },
        ],
      },
    });
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(body, { status: 400 }));
    const result = streamGemini({
      provider: "gemini",
      model: "gemini-3.8-flash",
      apiKey: "bad-key",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      messages: [{ role: "user", content: "hi" }],
    });
    const err = await result.response.then(
      () => {
        throw new Error("expected rejection");
      },
      (e: unknown) => e,
    );
    const formatted = formatError(err);
    expect(formatted.message).toMatch(/Gemini API key: it is not valid/);
    expect(formatted.guidance).toMatch(/aistudio\.google\.com\/apikey/);
    expect(formatted.message).not.toContain("INVALID_ARGUMENT");
  });

  it("does not call a public-API 403 a missing Code Assist licence", async () => {
    const body = JSON.stringify({
      error: {
        code: 403,
        message: "API key not valid. Please pass a valid API key.",
        status: "PERMISSION_DENIED",
        details: [{ reason: "SUBSCRIPTION_REQUIRED" }],
      },
    });
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(body, { status: 403 }));
    const result = streamGemini({
      provider: "gemini",
      model: "gemini-3.8-flash",
      apiKey: "bad-key",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      messages: [{ role: "user", content: "hi" }],
    });
    const err = await result.response.then(
      () => {
        throw new Error("expected rejection");
      },
      (e: unknown) => e,
    );
    expect(formatError(err).message).not.toMatch(/Code Assist licence/);
  });

  it("explains a personal account with no Code Assist licence instead of suggesting a model switch", async () => {
    // Real response on a Google AI Pro account (2026-10-16), every model: Google
    // stopped serving Code Assist to personal accounts on 2026-06-18.
    const body = JSON.stringify({
      error: {
        code: 403,
        message: "The caller does not have permission",
        status: "PERMISSION_DENIED",
        details: [
          {
            "@type": "type.googleapis.com/google.rpc.ErrorInfo",
            reason: "SUBSCRIPTION_REQUIRED",
            domain: "cloudcode-pa.googleapis.com",
          },
        ],
      },
    });
    expect(isCodeAssistLicenseRequired(403, body)).toBe(true);
    expect(isCodeAssistLicenseRequired(403, '{"error":{"code":403}}')).toBe(false);
    expect(isCodeAssistLicenseRequired(404, body)).toBe(false);

    for (const model of ["gemini-3.1-flash-lite", "gemini-3.8-flash"]) {
      globalThis.fetch = vi.fn().mockResolvedValue(new Response(body, { status: 403 }));
      const result = streamGemini({
        provider: "gemini",
        model,
        projectId: "test-project",
        apiKey: "access-token",
        messages: [{ role: "user", content: "hi" }],
      });
      const err = await result.response.then(
        () => {
          throw new Error("expected rejection");
        },
        (e: unknown) => e,
      );
      const formatted = formatError(err);
      expect(formatted.message).toMatch(/no Gemini Code Assist licence/);
      expect(formatted.message).toMatch(/every Gemini model/);
      expect(formatted.guidance).toMatch(/Standard or Enterprise licence/);
      // Never the old advice to switch to a Gemini model "that works".
      expect(formatted.guidance).not.toMatch(/it works on this account/);
    }
  });

  it.each(["gemini-3.8-flash", "gemini-3.5-flash-lite"])(
    "explains unavailable OAuth access for %s without promising paid access",
    async (model) => {
      globalThis.fetch = vi
        .fn()
        .mockResolvedValue(
          new Response(
            JSON.stringify({ error: { code: 404, message: "Requested entity was not found." } }),
            { status: 404 },
          ),
        );
      const result = streamGemini({
        provider: "gemini",
        model,
        projectId: "test-project",
        apiKey: "offline-test-key",
        messages: [{ role: "user", content: "hi" }],
      });
      const error = await result.response.then(
        () => {
          throw new Error("expected rejection");
        },
        (err: unknown) => err,
      );
      const formatted = formatError(error);
      expect(formatted.message).toContain(model);
      expect(formatted.message).toContain("does not guarantee Code Assist OAuth access");
      expect(formatted.guidance).toContain("Gemini 3.1 Flash Lite");
      expect(formatted.guidance).not.toContain("Enterprise");
      expect(globalThis.fetch).toHaveBeenCalledOnce();
    },
  );

  it("emits thoughts, text, and tool calls from SSE chunks", async () => {
    const body = [
      `data: ${JSON.stringify({
        candidates: [{ content: { parts: [{ text: "thinking", thought: true }] } }],
      })}\n\n`,
      `data: ${JSON.stringify({
        candidates: [
          {
            content: {
              parts: [
                { text: "hello" },
                {
                  functionCall: {
                    id: "call_2",
                    name: "read",
                    args: { file_path: "README.md" },
                  },
                },
              ],
            },
            finishReason: "STOP",
          },
        ],
        usageMetadata: {
          promptTokenCount: 7,
          candidatesTokenCount: 3,
          thoughtsTokenCount: 4,
          cachedContentTokenCount: 2,
        },
      })}\n\n`,
    ].join("");
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } }),
      );
    globalThis.fetch = fetchMock;

    const result = streamGemini({
      provider: "gemini",
      model: "gemini-3-flash-preview",
      projectId: "test-project",
      apiKey: "access-token",
      messages: [{ role: "user", content: "hi" }],
    });

    const events = [];
    for await (const event of result) events.push(event);
    const response = await result.response;

    expect(events).toContainEqual({ type: "thinking_delta", text: "thinking" });
    expect(events).toContainEqual({ type: "text_delta", text: "hello" });
    expect(events).toContainEqual({
      type: "toolcall_done",
      id: "call_2",
      name: "read",
      args: { file_path: "README.md" },
    });
    expect(response).toMatchObject({
      message: {
        content: [
          { type: "thinking", text: "thinking" },
          { type: "text", text: "hello" },
          { type: "tool_call", id: "call_2", name: "read", args: { file_path: "README.md" } },
        ],
      },
      stopReason: "tool_use",
      usage: { inputTokens: 5, outputTokens: 7, reasoningTokens: 4, cacheRead: 2 },
    });
  });

  it.each([
    {
      name: "ordinary output",
      usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 3 },
      expectedUsage: { inputTokens: 5, outputTokens: 3 },
    },
    {
      name: "reasoning-only output",
      usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 0, thoughtsTokenCount: 6 },
      expectedUsage: { inputTokens: 5, outputTokens: 6, reasoningTokens: 6 },
    },
  ])("normalizes $name for billing totals", async ({ usageMetadata, expectedUsage }) => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          response: {
            candidates: [
              { content: { parts: [{ text: "internal", thought: true }] }, finishReason: "STOP" },
            ],
            usageMetadata,
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const result = streamGemini({
      provider: "gemini",
      model: "gemini-3-flash-preview",
      projectId: "test-project",
      apiKey: "test-token",
      streaming: false,
      messages: [{ role: "user", content: "hi" }],
    });

    await expect(result.response).resolves.toMatchObject({ usage: expectedUsage });
  });
  describe("Antigravity sign-in route", () => {
    const AG_URL = "https://daily-cloudcode-pa.googleapis.com";
    const okSse = () =>
      new Response(
        `data: ${JSON.stringify({
          response: {
            candidates: [{ content: { parts: [{ text: "ok" }] }, finishReason: "STOP" }],
          },
        })}\n\n`,
        { status: 200, headers: { "content-type": "text/event-stream" } },
      );
    const agOptions = (model = "gemini-4-hydrogen") => ({
      provider: "gemini" as const,
      model,
      baseUrl: AG_URL,
      projectId: "proj-1",
      apiKey: "ag-token",
      messages: [{ role: "user" as const, content: "hi" }],
      promptCacheKey: "ezcoder:s",
    });
    const rejection = async (
      status: number,
      body: string,
    ): Promise<Error & Record<string, unknown>> => {
      globalThis.fetch = vi.fn().mockResolvedValue(new Response(body, { status }));
      return (await streamGemini(agOptions()).response.catch((e: unknown) => e)) as Error &
        Record<string, unknown>;
    };

    it.each([["gemini-4-hydrogen", "gemini-4-hydrogen-sonar"]])(
      "sends %s as %s in Antigravity's envelope",
      async (model, wire) => {
        const fetchMock = vi.fn().mockResolvedValue(okSse());
        globalThis.fetch = fetchMock;
        const result = streamGemini(agOptions(model));
        await result.response;
        const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
        expect(url.toString()).toBe(`${AG_URL}/v1internal:streamGenerateContent?alt=sse`);
        expect(init.headers).toMatchObject({
          Authorization: "Bearer ag-token",
          "Content-Type": "application/json",
          Accept: "text/event-stream",
          "User-Agent": expect.stringMatching(/^antigravity\/\S+ \w+\/\w+$/),
        });
        const body = JSON.parse(init.body as string);
        expect(body).toMatchObject({
          model: wire,
          userAgent: "antigravity",
          requestType: "agent",
          project: "proj-1",
          requestId: expect.stringMatching(/^agent-/),
          request: { contents: [{ role: "user", parts: [{ text: "hi" }] }] },
        });
        expect(body.request.session_id).toBeUndefined();
      },
    );

    it.each([
      [undefined, "claude-opus-5-5-low"],
      ["low", "claude-opus-5-5-low"],
      ["medium", "claude-opus-5-5-medium"],
      ["high", "claude-opus-5-5-high"],
      ["max", "claude-opus-5-5-high"],
    ] as const)(
      "sends Claude through Google at thinking %s as %s, without a thinkingConfig",
      async (thinking, wire) => {
        const fetchMock = vi.fn().mockResolvedValue(okSse());
        globalThis.fetch = fetchMock;
        await streamGemini({
          ...agOptions("google-claude-opus-5-5"),
          maxTokens: 1024,
          ...(thinking ? { thinking } : {}),
        }).response;
        const body = JSON.parse((fetchMock.mock.calls[0] as [URL, RequestInit])[1].body as string);
        expect(body.model).toBe(wire);
        expect(body.request.generationConfig).toEqual({ maxOutputTokens: 1024 });
      },
    );

    it("keeps Gemini's thinkingConfig on the sign-in", async () => {
      const fetchMock = vi.fn().mockResolvedValue(okSse());
      globalThis.fetch = fetchMock;
      await streamGemini({ ...agOptions(), thinking: "medium" }).response;
      const body = JSON.parse((fetchMock.mock.calls[0] as [URL, RequestInit])[1].body as string);
      expect(body.model).toBe("gemini-4-hydrogen-sonar");
      expect(body.request.generationConfig.thinkingConfig).toEqual({
        includeThoughts: true,
        thinkingLevel: "MEDIUM",
      });
    });

    it("refuses an unmapped model without calling fetch", async () => {
      const fetchMock = vi.fn();
      globalThis.fetch = fetchMock;
      await expect(streamGemini(agOptions("gemini-4-neon")).response).rejects.toThrow(
        "gemini-4-neon has no Antigravity model id",
      );
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("surfaces a spent quota as a usage-limit error with its reset time", async () => {
      const err = await rejection(
        429,
        JSON.stringify({
          error: {
            code: 429,
            status: "RESOURCE_EXHAUSTED",
            message: "You have exhausted your capacity on this model.",
            details: [{ metadata: { quotaResetTimeStamp: "2030-01-01T00:00:00Z" } }],
          },
        }),
      );
      expect(isUsageLimitError(err)).toBe(true);
      expect(err.message).toMatch(/Google plan's Gemini quota is used up/);
      expect(err.message).toMatch(/add a Google AI Studio API key/);
      expect(err.resetsAt).toBe(Date.parse("2030-01-01T00:00:00Z") / 1000);
      expect(err.statusCode).toBe(429);
    });

    it("retries a shared-capacity throttle, then reports it as the throttle it is, not your quota", async () => {
      vi.useFakeTimers();
      try {
        const body = JSON.stringify({
          error: {
            code: 429,
            status: "RESOURCE_EXHAUSTED",
            message: "Resource has been exhausted",
          },
        });
        const fetchMock = vi
          .fn()
          .mockImplementation(async () => new Response(body, { status: 429 }));
        globalThis.fetch = fetchMock;
        const outcome = streamGemini(agOptions("google-claude-opus-5-5")).response.catch(
          (e: unknown) => e as Error & Record<string, unknown>,
        );
        await vi.advanceTimersByTimeAsync(20_000);
        const err = (await outcome) as Error & Record<string, unknown>;
        expect(fetchMock).toHaveBeenCalledTimes(4);
        expect(isUsageLimitError(err)).toBe(false);
        expect(err.message).toMatch(/throttling this model.*isn't your quota/);
        expect(err.statusCode).toBe(429);
      } finally {
        vi.useRealTimers();
      }
    });

    it("recovers when a capacity throttle clears on retry", async () => {
      vi.useFakeTimers();
      try {
        const throttle = JSON.stringify({
          error: {
            code: 500,
            status: "INTERNAL",
            message: "throttled at level: HARD_THROTTLE hotspot",
          },
        });
        const fetchMock = vi
          .fn()
          .mockImplementationOnce(async () => new Response(throttle, { status: 500 }))
          .mockImplementation(async () => okSse());
        globalThis.fetch = fetchMock;
        const outcome = streamGemini(agOptions("google-claude-opus-5-5")).response;
        await vi.advanceTimersByTimeAsync(3_000);
        await expect(outcome).resolves.toMatchObject({ stopReason: "end_turn" });
        expect(fetchMock).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it("reads two JSON lines joined in one stream event", async () => {
      const line = (text: string): string =>
        `data: ${JSON.stringify({ response: { candidates: [{ content: { parts: [{ text }] } }] } })}`;
      globalThis.fetch = vi.fn().mockResolvedValue(
        new Response(`${line("Hel")}\n${line("lo")}\n\n`, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        }),
      );
      const result = await streamGemini(agOptions("google-claude-opus-5-5")).response;
      expect(result.message.content).toEqual([{ type: "text", text: "Hello" }]);
    });

    it("keeps a 429 with retryDelay transient", async () => {
      const err = await rejection(
        429,
        JSON.stringify({
          error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "Slow down." },
          details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "5s" }],
        }),
      );
      expect(isUsageLimitError(err)).toBe(false);
      expect(err.resetsAt).toEqual(expect.any(Number));
    });

    it("explains a 403 as a refused sign-in", async () => {
      const err = await rejection(
        403,
        JSON.stringify({ error: { code: 403, status: "PERMISSION_DENIED", message: "nope" } }),
      );
      expect(err.message).toBe(
        "Google refused the Antigravity sign-in for this request (HTTP 403).",
      );
      expect(err.hint).toBe("Sign in again under Gemini, or add a Google AI Studio API key.");
      expect(err.source).toBe("auth");
      expect(err.statusCode).toBe(403);
    });

    it("surfaces a 401 as status 401 so the session refreshes", async () => {
      const err = await rejection(
        401,
        JSON.stringify({ error: { code: 401, message: "expired" } }),
      );
      expect(err.statusCode).toBe(401);
    });

    it("never sends a request without a project", async () => {
      const fetchMock = vi.fn();
      globalThis.fetch = fetchMock;
      const err = (await streamGemini({ ...agOptions(), projectId: undefined }).response.catch(
        (e: unknown) => e,
      )) as Error & { source?: string };
      expect(err.message).toBe("Couldn't finish Google account setup. Sign in again under Gemini.");
      expect(err.source).toBe("auth");
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });
});

describe("streamGemini thought signatures", () => {
  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("keeps a call's real signature and replays it instead of the bypass value", async () => {
    const body = `data: ${JSON.stringify({
      candidates: [
        {
          content: {
            parts: [
              { text: "plan", thought: true },
              {
                functionCall: { id: "call_9", name: "read", args: { file_path: "a.ts" } },
                thoughtSignature: "real-signature",
              },
            ],
          },
          finishReason: "STOP",
        },
      ],
    })}\n\n`;
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(
        new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } }),
      );
    const first = await streamGemini({
      provider: "gemini",
      model: "gemini-4-hydrogen",
      apiKey: "k",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      messages: [{ role: "user", content: "hi" }],
    }).response;
    const call = (first.message.content as { type: string }[]).find((p) => p.type === "tool_call");
    expect(call).toMatchObject({ id: "call_9", thoughtSignature: "real-signature" });

    const replay = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "ok" }] } }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    globalThis.fetch = replay;
    await streamGemini({
      provider: "gemini",
      model: "gemini-4-hydrogen",
      apiKey: "k",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      streaming: false,
      messages: [
        { role: "user", content: "hi" },
        first.message,
        {
          role: "tool",
          content: [{ type: "tool_result", toolCallId: "call_9", content: "file" }],
        },
      ],
    }).response;
    const sent = JSON.parse((replay.mock.calls[0] as [URL, RequestInit])[1].body as string);
    expect(sent.contents[1]).toEqual({
      role: "model",
      parts: [
        {
          functionCall: { id: "call_9", name: "read", args: { file_path: "a.ts" } },
          thoughtSignature: "real-signature",
        },
      ],
    });
  });
});
