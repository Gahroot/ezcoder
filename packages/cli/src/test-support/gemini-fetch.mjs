import assert from "node:assert/strict";

const realFetch = globalThis.fetch;
const google = "https://generativelanguage.googleapis.com";
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  const headers = new Headers(init?.headers);
  if (
    !url.hostname.endsWith(".googleapis.com") &&
    !headers.has("x-goog-api-key") &&
    !headers.get("authorization")?.includes("legacy-gemini-token")
  ) {
    return realFetch(input, init);
  }
  assert.equal(url.origin, google, "Gemini must not use Code Assist or a custom endpoint");
  if (init?.method === "HEAD") return new Response(null);
  assert.equal(init?.method, "POST");
  assert.equal(url.pathname, "/v1beta/models/gemini-4-neon:streamGenerateContent");
  assert.equal(url.searchParams.get("alt"), "sse");
  assert.equal(headers.get("x-goog-api-key"), "test-ai-studio-key");
  assert.equal(headers.has("authorization"), false);
  assert.equal(init.redirect, "error");
  const body = JSON.parse(init.body);
  const parts = body.contents.flatMap((content) => content.parts);
  const result = parts.find((part) => part.functionResponse?.id === "fixture-read");
  const asksForTool = parts.some((part) => part.text === "Run the fixture tool call.");
  let part = { text: "Gemini fixture complete." };
  if (result) {
    assert.equal(result.functionResponse.name, "read");
    assert.match(result.functionResponse.response.content, /local fixture/);
  } else if (asksForTool) {
    assert.ok(
      body.tools.some((tool) => tool.functionDeclarations?.some((fn) => fn.name === "read")),
    );
    part = {
      functionCall: { id: "fixture-read", name: "read", args: { file_path: "gemini-fixture.txt" } },
    };
  }
  const chunk = {
    candidates: [{ content: { role: "model", parts: [part] }, finishReason: "STOP" }],
  };
  return new Response(`data: ${JSON.stringify(chunk)}\n\n`, {
    headers: { "content-type": "text/event-stream" },
  });
};
