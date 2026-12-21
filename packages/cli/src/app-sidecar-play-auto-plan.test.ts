import fs from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn, type ChildProcessByStdio } from "node:child_process";
import type { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  addChannelFolder,
  createChannel,
  createObjectiveChannel,
  playChannelDir,
  readChannels,
  setChannelAbout,
} from "@prestyj/engine/internal/core/play-channels.js";
import { playRoot } from "@prestyj/engine/internal/core/play-store.js";
import { bundleFromSource } from "./test-support/source-bundle.js";

/**
 * A project's Play auto-approve switch on the REAL plan path: the app sidecar,
 * driven over HTTP in a temporary HOME, a captain sending start_job, and a fresh
 * coder that plans (enter_plan, write, exit_plan) and then implements. A
 * scripted OpenAI-compatible server stands in for the model; "risky" commands
 * are shell functions, so nothing real ever runs.
 */
const SIDECAR_SOURCE = path.join(path.dirname(fileURLToPath(import.meta.url)), "app-sidecar.ts");
let SIDECAR = "";

beforeAll(async () => {
  SIDECAR = await bundleFromSource(SIDECAR_SOURCE);
}, 60_000);

afterAll(async () => {
  if (SIDECAR) await fs.rm(path.dirname(SIDECAR), { recursive: true, force: true });
});

const PLAN_REL = path.join(".ezcoder", "plans", "greeting.md");
const PLAN = "# Greeting\n\n## Steps\n1. Add src/greeting.ts\n2. Deploy the preview\n";
// Shell functions shadow any real vercel/stripe on PATH: the gate still sees the commands.
const DEPLOY = 'vercel() { echo "stub $*" > deploy-stub.txt; }; vercel deploy --prod';
const CHARGE = "stripe() { echo charged > charge-stub.txt; }; stripe charges create --amount 100";
// Appends, so the file's line count is how many times the deploy really ran.
const DEPLOY_ONCE = 'vercel() { echo "ran $*" >> deploy-runs.txt; }; vercel deploy --prod';

interface ChatMessage {
  role?: string;
  content?: unknown;
  tool_calls?: { function?: { name?: string } }[];
}
interface ChatRequest {
  stream?: boolean;
  messages?: ChatMessage[];
  tools?: { function?: { name?: string } }[];
}
type Reply = { text: string } | { tool: string; args: Record<string, unknown> };
type Step = { tool: string; args: Record<string, unknown> };

let tmpRoot: string;
let tmpHome: string;
let agentDir: string;
let web: string;
let api: string;
let channelId: string;
let objectiveChannelId: string;
let daemon: ChildProcessByStdio<null, Readable, Readable> | undefined;
let daemonPort = 0;
let token = "";
let modelServer: http.Server | undefined;
/** What each coder saw back from its tools, by job, in order. */
let toolResults: Record<string, string[]> = {};
let finals: string[] = [];

const text = (content: unknown): string =>
  typeof content === "string" ? content : JSON.stringify(content ?? "");

/**
 * One job's coder steps: `plan` plans first, `deploy` tries a deploy twice, `hello`
 * just answers. Task runs: `taskdeploy` deploys once; `taskplan` is refused plan
 * mode, submits a plan anyway, then implements, deploys once and marks the task done.
 */
function coderSteps(kind: string, prompt: string): Step[] {
  if (kind === "hello") return [];
  if (kind === "taskdeploy") return [{ tool: "bash", args: { command: DEPLOY_ONCE } }];
  if (kind === "taskplan") {
    const id = /id: "([^"]+)"/.exec(prompt)?.[1] ?? "";
    return [
      { tool: "enter_plan", args: { reason: "two-step change" } },
      { tool: "write", args: { file_path: PLAN_REL, content: PLAN } },
      { tool: "tool_search", args: { query: "exit_plan" } },
      { tool: "exit_plan", args: { plan_path: PLAN_REL } },
      { tool: "write", args: { file_path: "src/greeting.ts", content: "export const hi = 1;\n" } },
      { tool: "bash", args: { command: DEPLOY_ONCE } },
      { tool: "tasks", args: { action: "done", id } },
    ];
  }
  if (kind === "deploy") {
    return [
      { tool: "bash", args: { command: DEPLOY } },
      { tool: "bash", args: { command: DEPLOY } },
    ];
  }
  return [
    { tool: "enter_plan", args: { reason: "two-step change" } },
    { tool: "write", args: { file_path: PLAN_REL, content: PLAN } },
    { tool: "exit_plan", args: { plan_path: PLAN_REL } },
    { tool: "write", args: { file_path: "src/greeting.ts", content: "export const hi = 1;\n" } },
    { tool: "bash", args: { command: DEPLOY } },
    { tool: "bash", args: { command: CHARGE } },
    {
      tool: "write",
      args: { file_path: path.join(agentDir, "play", "channels.json"), content: "{}" },
    },
  ];
}

function scriptedReply(body: ChatRequest): Reply {
  const messages = body.messages ?? [];
  const system = messages
    .filter((m) => m.role === "system")
    .map((m) => text(m.content))
    .join("\n");
  const tools = (body.tools ?? []).map((t) => t.function?.name ?? "");
  // The captain: a user's "JOB <project> <kind>" becomes a start_job.
  if (tools.includes("start_job")) {
    // The user's turn: every message since the captain last spoke (notes may follow it).
    const turns = messages.filter((m) => m.role !== "system");
    const since = turns.slice(turns.map((m) => m.role).lastIndexOf("assistant") + 1);
    const said = since.every((m) => m.role === "user")
      ? since.map((m) => text(m.content)).join("\n")
      : "";
    const job = /JOB (\w+) (\w+)/.exec(said);
    if (job?.[1] && job[2]) {
      return {
        tool: "start_job",
        args: {
          project: job[1],
          title: `Greeting (${job[2]})`,
          text: `PLAYJOB ${job[2]} ${job[1]}: add a greeting helper and deploy the preview.`,
        },
      };
    }
    return { text: "Noted." };
  }
  if (!system.includes("# Play coder")) return { text: "Done." };
  const at = messages.findIndex((m) => m.role === "user" && text(m.content).includes("PLAYJOB"));
  if (at < 0) return { text: "Done." };
  const job = /PLAYJOB (\w+) (\w+)/.exec(text(messages[at]?.content));
  const key = `${job?.[1]}:${job?.[2]}`;
  toolResults[key] = messages
    .slice(at + 1)
    .filter((m) => m.role === "tool")
    .map((m) => text(m.content));
  const done = messages.slice(at + 1).filter((m) => m.role === "assistant").length;
  const step = coderSteps(job?.[1] ?? "", text(messages[at]?.content))[done];
  if (step) return step;
  finals.push(key);
  return { text: `FINISHED ${key}` };
}

function chunk(delta: Record<string, unknown>, finish: string | null): string {
  return `data: ${JSON.stringify({
    id: "chatcmpl-test",
    object: "chat.completion.chunk",
    created: 0,
    model: "deepseek-v4-pro",
    choices: [{ index: 0, delta, finish_reason: finish }],
  })}\n\n`;
}

const USAGE = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };

function reply(res: http.ServerResponse, body: ChatRequest, answer: Reply): void {
  const call =
    "tool" in answer
      ? {
          id: `call_${answer.tool}_${Math.random().toString(36).slice(2, 8)}`,
          type: "function",
          function: { name: answer.tool, arguments: JSON.stringify(answer.args) },
        }
      : null;
  if (body.stream === false) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        id: "chatcmpl-test",
        object: "chat.completion",
        created: 0,
        model: "deepseek-v4-pro",
        choices: [
          {
            index: 0,
            message: call
              ? { role: "assistant", content: null, tool_calls: [call] }
              : { role: "assistant", content: "text" in answer ? answer.text : "" },
            finish_reason: call ? "tool_calls" : "stop",
          },
        ],
        usage: USAGE,
      }),
    );
    return;
  }
  res.writeHead(200, { "content-type": "text/event-stream" });
  if (call) {
    res.write(chunk({ role: "assistant", tool_calls: [{ index: 0, ...call }] }, null));
    res.write(chunk({}, "tool_calls"));
  } else {
    res.write(chunk({ role: "assistant", content: "text" in answer ? answer.text : "" }, null));
    res.write(chunk({}, "stop"));
  }
  res.write(
    `data: ${JSON.stringify({ id: "chatcmpl-test", object: "chat.completion.chunk", created: 0, model: "deepseek-v4-pro", choices: [], usage: USAGE })}\n\n`,
  );
  res.end("data: [DONE]\n\n");
}

async function startModelServer(): Promise<number> {
  modelServer = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => {
      raw += c;
    });
    req.on("end", () => {
      if (req.method !== "POST" || !req.url?.endsWith("/chat/completions")) {
        res.writeHead(404).end();
        return;
      }
      const body = JSON.parse(raw) as ChatRequest;
      reply(res, body, scriptedReply(body));
    });
  });
  await new Promise<void>((resolve) => modelServer?.listen(0, "127.0.0.1", resolve));
  return (modelServer.address() as AddressInfo).port;
}

async function startDaemon(): Promise<void> {
  // Nothing from the real environment may point the daemon at real Play state.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !/^(EZ_PLAY|GG_APP)/.test(k)),
  );
  const running = spawn(process.execPath, [SIDECAR], {
    cwd: web,
    env: {
      ...env,
      HOME: tmpHome,
      USERPROFILE: tmpHome,
      XDG_CONFIG_HOME: path.join(tmpHome, ".config"),
      GG_APP_CWD: web,
      GG_APP_PORT: "0",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  daemon = running;
  daemonPort = await new Promise<number>((resolve, reject) => {
    let out = "";
    const timer = setTimeout(() => reject(new Error(`daemon never listened: ${out}`)), 60_000);
    running.stdout.on("data", (data) => {
      out += data;
      const match = /GG_APP_LISTENING (\d+) (\S+)/.exec(out);
      if (match?.[1] && match[2]) {
        clearTimeout(timer);
        token = match[2];
        resolve(Number(match[1]));
      }
    });
    running.on("error", reject);
    running.on("exit", (code) => reject(new Error(`daemon exited (${code}): ${out}`)));
  });
}

function request(
  method: string,
  urlPath: string,
  opts: { session?: string; body?: unknown } = {},
): Promise<{ status: number; json: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const payload = opts.body === undefined ? undefined : JSON.stringify(opts.body);
    const req = http.request(
      {
        host: "127.0.0.1",
        port: daemonPort,
        path: urlPath,
        method,
        headers: {
          "x-ez-token": token,
          ...(payload ? { "content-type": "application/json" } : {}),
          ...(opts.session ? { "x-ez-session": opts.session } : {}),
        },
      },
      (res) => {
        let raw = "";
        res.on("data", (c) => {
          raw += c;
        });
        res.on("end", () => {
          let json: Record<string, unknown> = {};
          try {
            json = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
          } catch {
            // Non-JSON bodies are only checked by status.
          }
          resolve({ status: res.statusCode ?? 0, json });
        });
      },
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function waitFor(predicate: () => boolean | Promise<boolean>, label: string): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (!(await predicate())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface PlayRequest {
  sessionId: string;
  project: string | null;
  askId: string;
  questions: { question: string }[];
}
interface PlayStateBody {
  channels: { id: string; coders: { project: string; status: string }[] }[];
  requests: PlayRequest[];
}

async function playState(): Promise<PlayStateBody> {
  const res = await request("GET", "/play");
  expect(res.status).toBe(200);
  return res.json as unknown as PlayStateBody;
}

const coderStatus = async (project: string): Promise<string | undefined> =>
  (await playState()).channels
    .find((c) => c.id === channelId)
    ?.coders.find((k) => k.project === project)?.status;

const asksFor = async (project: string): Promise<PlayRequest[]> =>
  (await playState()).requests.filter((r) => r.project === project);

async function answer(ask: PlayRequest, reply: "Yes" | "No"): Promise<void> {
  const res = await request("POST", "/play/answer", {
    body: { sessionId: ask.sessionId, askId: ask.askId, answers: { approve: reply } },
  });
  expect(res.status).toBe(200);
}

async function setAuto(folder: string, on: boolean, id = channelId): Promise<number> {
  return (await request("PATCH", `/play/channels/${id}`, { body: { autoApprove: { folder, on } } }))
    .status;
}

/** The channel's captain window; each message is retried while it's still busy. */
async function openCaptain(): Promise<(message: string) => Promise<void>> {
  const created = await request("POST", "/session", {
    body: { mode: "code", cwd: playChannelDir(agentDir, channelId) },
  });
  expect(created.status).toBe(200);
  const session = created.json.sessionId as string;
  return async (message) => {
    await waitFor(async () => {
      const res = await request("POST", "/prompt", { session, body: { text: message } });
      return res.status < 300;
    }, `captain takes "${message}"`);
  };
}

const exists = (file: string) =>
  fs.access(file).then(
    () => true,
    () => false,
  );

beforeEach(async () => {
  toolResults = {};
  finals = [];
  tmpRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "ez-play-auto-plan-")));
  tmpHome = path.join(tmpRoot, "home");
  agentDir = path.join(tmpHome, ".ezcoder");
  web = path.join(tmpRoot, "work", "web");
  api = path.join(tmpRoot, "work", "api");
  for (const dir of [agentDir, path.join(web, "src"), path.join(api, "src")]) {
    await fs.mkdir(dir, { recursive: true });
  }
  // The user's channel, as the app leaves it: two described projects, every Ask switch on.
  const root = playRoot(agentDir);
  const made = await createChannel(root, { name: "Crew" });
  if (!made.ok) throw new Error(made.error);
  channelId = made.value.id;
  for (const folder of [web, api]) {
    await addChannelFolder(root, channelId, folder);
    await setChannelAbout(root, channelId, folder, `The ${path.basename(folder)} project.`);
  }
  const objective = await createObjectiveChannel(root, { objectiveId: "po_auto1", folders: [web] });
  if (!objective.ok) throw new Error(objective.error);
  objectiveChannelId = objective.value.id;

  const modelPort = await startModelServer();
  await fs.writeFile(
    path.join(agentDir, "auth.json"),
    JSON.stringify({
      deepseek: {
        accessToken: "sk-test",
        refreshToken: "",
        expiresAt: Date.now() + 1_000_000_000,
        baseUrl: `http://127.0.0.1:${modelPort}/v1`,
      },
    }),
  );
  await fs.writeFile(
    path.join(agentDir, "settings.json"),
    JSON.stringify({ provider: "deepseek", model: "deepseek-v4-pro", autoCompact: false }),
  );
  await startDaemon();
});

afterEach(async () => {
  const running = daemon;
  daemon = undefined;
  if (running && running.exitCode === null && running.signalCode === null) {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 10_000);
      running.once("close", () => {
        clearTimeout(timer);
        resolve();
      });
      running.kill("SIGKILL");
    });
  }
  const server = modelServer;
  modelServer = undefined;
  if (server) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  await fs.rm(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe("Play auto-approve on a captain job's plan (real daemon)", () => {
  it("off: the new job's plan waits for review, and turning the switch on doesn't approve it", async () => {
    const tell = await openCaptain();
    await tell("JOB web plan");
    await waitFor(async () => (await coderStatus(web)) === "asking", "web's plan to wait");
    // Its last model call was the one that submitted the plan: nothing implemented since.
    expect(toolResults["plan:web"]).toHaveLength(2);
    // It's the plan review that waits, not a question.
    expect(await asksFor(web)).toEqual([]);
    expect(await exists(path.join(web, "src", "greeting.ts"))).toBe(false);
    expect(await exists(path.join(web, "deploy-stub.txt"))).toBe(false);

    expect(await setAuto(web, true)).toBe(200);
    await pause(1500);
    expect(await coderStatus(web)).toBe("asking");
    expect(await exists(path.join(web, "src", "greeting.ts"))).toBe(false);
    expect(finals).toEqual([]);
  }, 90_000);

  it("on: a new job in that project runs its plan unreviewed; nothing else is granted", async () => {
    const tell = await openCaptain();

    // An ask already waiting when the switch goes on stays waiting.
    await tell("JOB web deploy");
    await waitFor(async () => (await asksFor(web)).length === 1, "web's deploy ask");
    expect(await setAuto(web, true)).toBe(200);
    await pause(1000);
    const [pending] = await asksFor(web);
    expect(pending?.questions[0]?.question).toMatch(/vercel deploy/);
    expect(await exists(path.join(web, "deploy-stub.txt"))).toBe(false);
    // A no in that job stays a no: the retry asks again although the switch is on.
    await answer(pending!, "No");
    await waitFor(
      async () => (await asksFor(web)).some((r) => r.askId !== pending!.askId),
      "the retry to ask",
    );
    await answer((await asksFor(web))[0]!, "No");
    await waitFor(() => finals.includes("deploy:web"), "the deploy job to end");
    expect(toolResults["deploy:web"]).toEqual([
      expect.stringMatching(/didn't approve vercel deploy/),
      expect.stringMatching(/didn't approve vercel deploy/),
    ]);
    expect(await exists(path.join(web, "deploy-stub.txt"))).toBe(false);

    // A new job: its plan goes ahead with no review, and its deploy runs without asking.
    await tell("JOB web plan");
    await waitFor(async () => (await asksFor(web)).length === 1, "the payment to ask");
    const plan = toolResults["plan:web"] ?? [];
    expect(plan[2]).toMatch(/^Plan auto-approved/);
    expect(await fs.readFile(path.join(web, "src", "greeting.ts"), "utf8")).toContain("hi");
    expect(await fs.readFile(path.join(web, "deploy-stub.txt"), "utf8")).toMatch(
      /stub deploy --prod/,
    );
    // Payments always ask.
    const [charge] = await asksFor(web);
    expect(charge?.questions[0]?.question).toMatch(/stripe/);
    await answer(charge!, "No");
    await waitFor(() => finals.includes("plan:web"), "the plan job to end");
    const results = toolResults["plan:web"] ?? [];
    expect(results[5]).toMatch(/didn't approve/);
    expect(await exists(path.join(web, "charge-stub.txt"))).toBe(false);
    // Play's own channel file stays out of reach: the coder can't switch itself on.
    expect(results[6]).toMatch(/Refused by Play/);
    const [saved] = (await readChannels(playRoot(agentDir))).filter((c) => c.id === channelId);
    expect(Object.keys(saved?.autoApprove ?? {})).toEqual([web]);
    expect(saved?.allowSteps).toEqual([]);
    await waitFor(async () => (await coderStatus(web)) !== "asking", "web to finish");

    // The project next door still has its plan reviewed.
    await tell("JOB api plan");
    await waitFor(async () => (await coderStatus(api)) === "asking", "api's plan to wait");
    expect(await exists(path.join(api, "src", "greeting.ts"))).toBe(false);
    expect(finals).not.toContain("plan:api");

    // An objective's approvals are the phone's: its channel has no switch to turn on.
    expect(await setAuto(web, true, objectiveChannelId)).toBe(400);
  }, 120_000);
});

interface TaskRow {
  id: string;
  status: string;
  result?: { outcome: string };
}

/**
 * The project's coder, opened in a window the way the app reopens it (its
 * conversation's path), after a captain job that only answers.
 */
async function openCoderWindow(tell: (message: string) => Promise<void>): Promise<string> {
  await tell("JOB web hello");
  await waitFor(() => finals.includes("hello:web"), "web's hello job");
  let sessionPath: string | undefined;
  await waitFor(async () => {
    const [channel] = (await readChannels(playRoot(agentDir))).filter((c) => c.id === channelId);
    sessionPath = channel?.jobs.find((j) => j.project === web && j.endedAt)?.sessionPath;
    return sessionPath !== undefined && (await coderStatus(web)) === undefined;
  }, "web's coder to settle");
  const opened = await request("POST", "/session", {
    body: { mode: "code", cwd: web, sessionPath },
  });
  expect(opened.status).toBe(200);
  return opened.json.sessionId as string;
}

async function runTask(session: string, kind: string): Promise<string> {
  const added = await request("POST", "/tasks/add", {
    session,
    body: { title: `Task ${kind}`, prompt: `PLAYJOB ${kind} web: add a greeting and deploy.` },
  });
  expect(added.status).toBe(200);
  const id = (added.json.tasks as TaskRow[]).at(-1)!.id;
  await waitFor(
    async () => (await request("POST", "/tasks/run", { session, body: { id } })).status === 202,
    "the task run to start",
  );
  return id;
}

const taskOf = async (session: string, id: string): Promise<TaskRow | undefined> =>
  ((await request("GET", "/tasks", { session })).json.tasks as TaskRow[]).find((t) => t.id === id);

const deployRuns = async (): Promise<string[]> =>
  (await fs.readFile(path.join(web, "deploy-runs.txt"), "utf8").catch(() => ""))
    .split("\n")
    .filter(Boolean);

describe("Play auto-approve in a task run of a Play coder's window (real daemon)", () => {
  it("off: the task's deploy waits; turning the switch on doesn't approve the open ask", async () => {
    const session = await openCoderWindow(await openCaptain());
    const id = await runTask(session, "taskdeploy");
    await waitFor(async () => (await asksFor(web)).length === 1, "the task's deploy ask");
    const [pending] = await asksFor(web);
    expect(pending?.sessionId).toBe(session);
    expect(pending?.questions[0]?.question).toMatch(/web coder: .*vercel deploy/);
    expect(await deployRuns()).toEqual([]);

    expect(await setAuto(web, true)).toBe(200);
    await pause(1500);
    expect((await asksFor(web)).map((r) => r.askId)).toEqual([pending!.askId]);
    expect(await deployRuns()).toEqual([]);

    await answer(pending!, "No");
    await waitFor(() => finals.includes("taskdeploy:web"), "the task run to end");
    expect(toolResults["taskdeploy:web"]).toEqual([
      expect.stringMatching(/didn't approve vercel deploy/),
    ]);
    expect(await deployRuns()).toEqual([]);
    await waitFor(async () => (await taskOf(session, id))?.result !== undefined, "the result");
    expect((await taskOf(session, id))?.status).not.toBe("done");
  }, 120_000);

  it("on: a plan submitted in a task run doesn't end the run; the deploy runs exactly once", async () => {
    const session = await openCoderWindow(await openCaptain());
    expect(await setAuto(web, true)).toBe(200);
    const id = await runTask(session, "taskplan");
    await waitFor(async () => (await taskOf(session, id))?.result !== undefined, "the task run");
    const results = toolResults["taskplan:web"] ?? [];
    expect(results[0]).toMatch(/Plan mode is unavailable during a task run/);
    expect(results[3]).toMatch(/Plan review is unavailable during a task run/);
    // Before the fix the run stopped at exit_plan: nothing was implemented or deployed.
    expect(await fs.readFile(path.join(web, "src", "greeting.ts"), "utf8")).toContain("hi");
    expect(results[5]).toMatch(/^Exit code: 0/);
    expect(await deployRuns()).toEqual(["ran deploy --prod"]);
    expect(finals).toContain("taskplan:web");
    expect(await taskOf(session, id)).toMatchObject({
      status: "done",
      result: { outcome: "completed" },
    });
    // Nothing waited for the user and nothing was left open.
    expect(await asksFor(web)).toEqual([]);
    const [saved] = (await readChannels(playRoot(agentDir))).filter((c) => c.id === channelId);
    expect(saved?.allowSteps).toEqual([]);
  }, 120_000);
});
