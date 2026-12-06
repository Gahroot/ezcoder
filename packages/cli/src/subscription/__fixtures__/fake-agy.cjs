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
      ...(scenario === "pro"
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
      result(id, {
        protocolVersion: scenario === "v2" ? 2 : 1,
        agentCapabilities: { loadSession: scenario !== "no-load" },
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
      assert.deepEqual(params.mcpServers, []);
      if (method === "session/load") assert.equal(params.sessionId, sessionId);
      if (
        signedIn ||
        scenario === "preauthorized" ||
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
      if (text === "simple" || scenario === "preauthorized") {
        chunk(text);
        result(id, { stopReason: "end_turn" });
        break;
      }
      if (text === "exit") process.exit(17);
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
      assert.equal(turn.permissionCancelled, true);
      result(turn.id, { stopReason: "cancelled" });
      turn = undefined;
      break;
    case undefined:
      if (id === "wrong-scope") {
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
