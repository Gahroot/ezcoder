const assert = require("node:assert/strict");
const { readFileSync, realpathSync, writeFileSync } = require("node:fs");
const { spawn } = require("node:child_process");
const { createInterface } = require("node:readline");

assert.equal(process.env.GG_APP_TOKEN, undefined);
assert.equal(process.env.GEMINI_API_KEY, undefined);
const { appendFileSync } = require("node:fs");
appendFileSync("acp-spawned", `${process.pid}\n`);
const scenario = readFileSync("scenario", "utf8");
const sessionId = "fake-acp-session";
let signedIn = false;
let model = "hydrogen";
let thinking = "low";
let turn;
let mcpServers = [];

// Speaks MCP Streamable HTTP to the client's `ez` server, the way agy would.
async function mcp(method, params, id) {
  const server = mcpServers.find((entry) => entry.name === "ez");
  const headers = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };
  for (const { name, value } of server.headers) headers[name] = value;
  if (mcpSession) headers["mcp-session-id"] = mcpSession;
  const res = await fetch(server.url, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", method, params, ...(id === undefined ? {} : { id }) }),
  });
  mcpSession = res.headers.get("mcp-session-id") ?? mcpSession;
  if (id === undefined) return res.status;
  return (await res.json()).result;
}
let mcpSession;

async function agentTurn(id, prompt) {
  // EZ Coder sends its context first on a fresh session; the instruction is the last paragraph.
  const text = prompt.split("\n\n").at(-1);
  if (text === "wait") {
    turn = { id, text, agent: true };
    update("agent_message_chunk", { content: { type: "text", text: "waiting" } });
    return;
  }
  if (text === "suspend") {
    fail(
      id,
      -32603,
      "This service has been disabled in this account for violation of Terms of Service. Please submit an appeal to continue using this product.",
    );
    return;
  }
  if (text === "quota") {
    fail(id, -32603, "429 RESOURCE_EXHAUSTED: quota exceeded");
    return;
  }
  if (text.startsWith("ask ")) {
    turn = { id, text, agent: true };
    send({
      id: "agent-permission",
      method: "session/request_permission",
      params: {
        sessionId,
        toolCall: {
          toolCallId: "shell",
          title: "Run command",
          kind: "execute",
          rawInput: { command: text.slice(4) },
        },
        options: [
          { optionId: "yes", name: "Allow once", kind: "allow_once" },
          { optionId: "no", name: "Reject once", kind: "reject_once" },
        ],
      },
    });
    return;
  }
  if (text.startsWith("use ez ")) {
    const [, , name, ...rest] = text.split(" ");
    await mcp(
      "initialize",
      {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "fake-agy", version: "0" },
      },
      1,
    );
    await mcp("notifications/initialized", {});
    const { tools } = await mcp("tools/list", {}, 2);
    writeFileSync("mcp-tools.json", JSON.stringify(tools.map((tool) => tool.name)));
    update("tool_call", {
      toolCallId: "mcp-1",
      title: `ez/${name}`,
      kind: "other",
      status: "in_progress",
    });
    const called = await mcp(
      "tools/call",
      { name, arguments: JSON.parse(rest.join(" ") || "{}") },
      3,
    );
    update("tool_call_update", { toolCallId: "mcp-1", status: "completed" });
    chunk(`tool said: ${called.content.map((part) => part.text).join("")}`);
    result(id, { stopReason: "end_turn" });
    return;
  }
  if (text === "native") {
    update("agent_thought_chunk", { content: { type: "text", text: "Reading" } });
    update("tool_call", {
      toolCallId: "native-1",
      title: "Read README.md",
      kind: "read",
      status: "pending",
      rawInput: { path: "README.md" },
    });
    update("tool_call_update", {
      toolCallId: "native-1",
      status: "completed",
      content: [{ type: "content", content: { type: "text", text: "# Readme" } }],
    });
  }
  chunk(`agy: ${text}`);
  result(id, { stopReason: "end_turn" });
}
const choose = (value, name) => ({ value, name });
const configOptions = () => [
  {
    id: "model",
    name: "Model",
    type: "select",
    category: "model",
    currentValue: model,
    options: [
      choose("hydrogen", "Gemini 4 Hydrogen"),
      ...(scenario === "pro" || scenario === "agent"
        ? [
            {
              group: "pro",
              name: "Pro",
              options: [choose("neon", "Gemini 4 Neon"), choose("carbon", "Gemini 4 Carbon")],
            },
          ]
        : []),
    ],
  },
  {
    id: "effort",
    name: "Thinking",
    type: "select",
    category: "thought_level",
    currentValue: thinking,
    options: [choose("low", "Low"), choose("high", "High")],
  },
];

const send = (message) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const result = (id, value) => send({ id, result: value });
const fail = (id, code, message) => send({ id, error: { code, message } });
const update = (sessionUpdate, data, target = sessionId) =>
  send({
    method: "session/update",
    params: { sessionId: target, update: { sessionUpdate, ...data } },
  });
const chunk = (text, target) =>
  update("agent_message_chunk", { content: { type: "text", text } }, target);
const permission = (id, target) =>
  send({
    id,
    method: "session/request_permission",
    params: {
      sessionId: target,
      toolCall: {
        toolCallId: "read",
        title: "Read fixture",
        status: "pending",
        locations: [{ path: "example.txt", line: 3 }],
        rawInput: { file: "example.txt", sample: "must-not-reach-acp" },
      },
      options: [
        { optionId: "yes", name: "Allow once", kind: "allow_once" },
        { optionId: "no", name: "Deny once", kind: "reject_once" },
      ],
    },
  });

createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params, result: response, jsonrpc } = JSON.parse(line);
  assert.equal(jsonrpc, "2.0");
  appendFileSync("acp-rpc.jsonl", `${line}\n`);
  switch (method) {
    case "initialize":
      assert.equal(params.protocolVersion, 1);
      // Shaped like agy 1.5.27's reply (see .ezcoder/plans/agy-probe.md).
      result(id, {
        protocolVersion: scenario === "v2" ? 2 : 1,
        agentCapabilities: {
          loadSession: scenario !== "no-load",
          mcpCapabilities: { http: true },
          promptCapabilities: { image: true, audio: true, embeddedContext: true },
        },
        authMethods: [
          { id: "oauth-personal", name: "Personal" },
          { id: "other", name: "Other" },
        ],
      });
      break;
    case "authenticate":
      assert.deepEqual(params, { methodId: "oauth-personal" });
      if (scenario === "login-cancelled") fail(id, -32603, "User cancelled in the browser");
      else {
        signedIn = true;
        result(id, {});
      }
      break;
    case "session/load":
    case "session/new":
      assert.equal(realpathSync(params.cwd), realpathSync(process.cwd()));
      if (scenario === "agent") {
        for (const server of params.mcpServers) {
          assert.equal(server.type, "http");
          assert.match(server.url, /^http:\/\/127\.0\.0\.1:\d+\//);
        }
        mcpServers = params.mcpServers;
        appendFileSync("acp-sessions.jsonl", `${JSON.stringify({ method, mcpServers })}\n`);
      } else assert.deepEqual(params.mcpServers, []);
      if (method === "session/load") assert.equal(params.sessionId, sessionId);
      if (
        signedIn ||
        scenario === "preauthorized" ||
        scenario === "agent" ||
        scenario === "no-load" ||
        scenario === "hung"
      ) {
        if (method === "session/load") {
          const history = JSON.parse(
            readFileSync("acp-history.json", { encoding: "utf8", flag: "a+" }) || "[]",
          );
          for (const { input, output } of history) {
            update("user_message_chunk", { content: { type: "text", text: input } });
            chunk(output);
          }
        }
        result(id, { sessionId, configOptions: configOptions() });
      } else fail(id, -32000, "Sign in required");
      break;
    case "session/set_config_option":
      assert.equal(params.sessionId, sessionId);
      assert.ok(["model", "effort"].includes(params.configId));
      if (params.configId === "model") model = params.value;
      else thinking = params.value;
      result(id, { configOptions: configOptions() });
      break;
    case "session/prompt": {
      assert.equal(params.sessionId, sessionId);
      assert.equal(params.prompt[0].type, "text");
      assert.equal(turn, undefined);
      const text = params.prompt[0].text;
      if (scenario === "hung") break;
      appendFileSync("acp-prompts.jsonl", `${JSON.stringify(text)}\n`);
      if (text.split("\n\n").at(-1) === "exit") process.exit(17);
      if (scenario === "agent") {
        agentTurn(id, text).catch((error) => fail(id, -32603, String(error)));
        break;
      }
      if (text === "simple" || scenario === "preauthorized") {
        chunk(text);
        result(id, { stopReason: "end_turn" });
        break;
      }
      if (text === "start child") {
        const worker = spawn(
          process.execPath,
          [
            "-e",
            `require('node:net').createServer().listen(0, '127.0.0.1', function () { process.send(this.address().port); })`,
          ],
          { stdio: ["ignore", "ignore", "ignore", "ipc"] },
        );
        worker.once("message", (port) => {
          writeFileSync("descendant.json", JSON.stringify({ pid: worker.pid, port }));
          result(id, { stopReason: "end_turn" });
        });
        break;
      }
      turn = { id, text, permissionCancelled: false };
      chunk("ignore the wrong session", "other-session");
      permission("wrong-scope", "other-session");
      update("agent_thought_chunk", { content: { type: "text", text: "Inspecting fixture" } });
      update("tool_call", { toolCallId: "read", title: "Read fixture", status: "pending" });
      chunk(`${text} (${model}/${thinking}): `);
      permission("review", sessionId);
      if (scenario === "parallel-permissions") permission("second-review", sessionId);
      break;
    }
    case "session/cancel":
      assert.equal(id, undefined);
      assert.deepEqual(params, { sessionId });
      if (turn?.agent) {
        result(turn.id, { stopReason: "cancelled" });
        turn = undefined;
        break;
      }
      assert.equal(turn.permissionCancelled, true);
      result(turn.id, { stopReason: "cancelled" });
      turn = undefined;
      break;
    case undefined:
      if (id === "agent-permission") {
        const allowed =
          response.outcome.outcome === "selected" && response.outcome.optionId === "yes";
        chunk(allowed ? "approved" : "rejected");
        result(turn.id, { stopReason: "end_turn" });
        turn = undefined;
      } else if (id === "wrong-scope") {
        assert.deepEqual(response, { outcome: { outcome: "cancelled" } });
      } else {
        assert.ok(
          id === "review" || (scenario === "parallel-permissions" && id === "second-review"),
        );
        if (response.outcome.outcome === "cancelled") {
          turn.permissionCancelled = true;
        } else {
          assert.equal(response.outcome.outcome, "selected");
          const expected = turn.text === "deny" ? "no" : "yes";
          assert.equal(response.outcome.optionId, expected);
          if (scenario === "parallel-permissions" && id === "review") break;
          update("tool_call_update", {
            toolCallId: "read",
            status: expected === "yes" ? "completed" : "failed",
          });
          const output = expected === "yes" ? "allowed ✓" : "denied";
          const history = JSON.parse(
            readFileSync("acp-history.json", { encoding: "utf8", flag: "a+" }) || "[]",
          );
          history.push({ input: turn.text, output });
          writeFileSync("acp-history.json", JSON.stringify(history));
          chunk(output);
          update("config_option_update", { configOptions: configOptions() });
          result(turn.id, { stopReason: "end_turn" });
          chunk("ignore after prompt result");
          turn = undefined;
        }
      }
      break;
    default:
      throw new Error(`Unexpected method ${method}`);
  }
});
