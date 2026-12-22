import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentTool } from "@prestyj/agent";
import {
  PLAY_AGENT_DIR_ENV,
  PLAY_CHANNEL_ENV,
  PLAY_DENIED_ENV,
  PLAY_PROJECT_ENV,
  playRiskKind,
  playStepAllowance,
  readPlayStepAllowance,
  readProjectAutoApprove,
} from "./play-auto-approve.js";
import {
  addChannelFolder,
  createChannel,
  createObjectiveChannel,
  readChannels,
  removeChannelFolder,
  updateChannel,
} from "./play-channels.js";
import { PLAY_JOB_GATE_ENV, classifyCommand, wrapToolForPlayChild } from "./play-gate.js";
import { playRoot } from "./play-store.js";

// Every test runs on its own temporary Play folder; nothing touches ~/.ezcoder.
let agentDir: string;
let root: string;
let web: string;
let api: string;

beforeEach(async () => {
  agentDir = await fs.mkdtemp(path.join(os.tmpdir(), "ez-play-auto-"));
  root = playRoot(agentDir);
  web = path.join(agentDir, "work", "web");
  api = path.join(agentDir, "work", "api");
  await fs.mkdir(web, { recursive: true });
  await fs.mkdir(api, { recursive: true });
});

afterEach(async () => {
  await fs.rm(agentDir, { recursive: true, force: true });
});

async function crew(name = "Crew"): Promise<string> {
  const made = await createChannel(root, { name });
  if (!made.ok) throw new Error(made.error);
  await addChannelFolder(root, made.value.id, web);
  await addChannelFolder(root, made.value.id, api);
  return made.value.id;
}

const VERCEL = "vercel deploy --prod";

describe("playRiskKind: which switch covers a step", () => {
  it.each([
    ["git push origin main", "push"],
    ["git push origin --delete old", "branch-delete"],
    ["git branch -D old", "branch-delete"],
    ["gh pr merge 3", "merge"],
    ["npm install lodash", "install"],
    [VERCEL, "deploy"],
    ["npx vercel --prod", "deploy"],
    ["npm publish", "deploy"],
    ["gh pr comment 3 --body hi", "external"],
    // Always asks: payments, credentials, deleting data outside a branch.
    ["stripe charges create", null],
    ["vercel login", null],
    ["gh auth login", null],
    ["rm -rf ~/projects", null],
    [`rm -rf ${os.tmpdir()}`, null],
    [`rm -rf ${path.join(os.tmpdir(), "*")}`, null],
    [`rm -rf ${path.join(os.tmpdir(), "a")} ~/projects`, null],
    [`rm -rf ${path.join(os.tmpdir(), "a")}$(cat rest)`, null],
    [`rm -rf ${os.tmpdir()}/a/../../b`, null],
    [`ln -s ~ /tmp/a; rm -rf ${path.join(os.tmpdir(), "a")}`, null],
    [`mv ~/work /tmp/a && rm -rf ${path.join(os.tmpdir(), "a")}`, null],
    [`ls ~ | xargs rm -rf ${path.join(os.tmpdir(), "a")}`, null],
    // The project's switch alone covers its temp files.
    [`rm -rf ${path.join(os.tmpdir(), "elsewhere")} > /dev/null`, "temp-delete"],
    ["git reset --hard HEAD~1", null],
    ["gh repo delete me/app --yes", null],
  ])("%s → %s", (command, kind) => {
    const risk = classifyCommand(command, web, {});
    expect(risk).not.toBeNull();
    expect(playRiskKind(risk!)).toBe(kind);
  });

  it.skipIf(process.platform === "win32")(
    "a temp symlink can't lead a delete elsewhere",
    async () => {
      const link = path.join(agentDir, "link");
      await fs.symlink(os.homedir(), link);
      const kindOf = (target: string) => playRiskKind(classifyCommand(`rm -rf ${target}`, web)!);
      expect(kindOf(`${link}/projects`)).toBeNull();
      expect(kindOf(`${link}/`)).toBeNull();
      expect(kindOf(link)).toBe("temp-delete");
    },
  );

  it("a checkout in the temp folder still asks", async () => {
    const repo = path.join(agentDir, "clone");
    await fs.mkdir(path.join(repo, ".git"), { recursive: true });
    expect(playRiskKind(classifyCommand(`rm -rf ${repo}`, web)!)).toBeNull();
  });

  it("a project's .env is a switch; keys in the home folder are not", () => {
    expect(playRiskKind({ cls: "credential", step: "editing .env.local" })).toBe("env");
    expect(playRiskKind({ cls: "credential", step: "editing /home/me/.aws/credentials" })).toBe(
      null,
    );
    expect(playRiskKind({ cls: "dependency", step: "editing requirements.txt" })).toBe("deps");
  });
});

describe("a project's auto-approve switch", () => {
  it("is off by default and in legacy files, which keep their Ask choices as they were", async () => {
    await fs.mkdir(root, { recursive: true });
    const legacy = {
      schemaVersion: 1,
      channels: [
        {
          id: "old",
          name: "Old",
          lead: {
            name: "Taichō",
            critter: { body: "round", ears: "cat", eyes: "big", tint: "sky" },
          },
          folders: [web],
          about: {},
          jobs: [],
          watch: { ci: true, pr: true },
          allowSteps: ["push", "install"],
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    };
    await fs.writeFile(path.join(root, "channels.json"), JSON.stringify(legacy));
    const [old] = await readChannels(root);
    expect(old!.autoApprove).toEqual({});
    expect(old!.allowSteps).toEqual(["push", "install"]);
    const scope = { agentDir, channelId: "old", project: web };
    // The upgrade grants nothing new: a Vercel deploy still asks, pushes stay allowed.
    expect(await readPlayStepAllowance(scope, "deploy")).toBeNull();
    expect(await readPlayStepAllowance(scope, "push")).toBe("channel");
    expect(await readProjectAutoApprove(scope)).toBe(false);
  });

  it("covers every switchable kind and plan review for that project only, and survives a restart", async () => {
    const id = await crew();
    const other = await crew("Other");
    const on = await updateChannel(
      root,
      id,
      { autoApprove: { folder: web, on: true } },
      () => new Date("2026-12-21T10:00:00.000Z"),
    );
    expect(on.ok && on.value.autoApprove).toEqual({ [web]: { since: "2026-12-21T10:00:00.000Z" } });

    // A fresh read of the file, as a restarted sidecar or a new captain job sees it.
    const raw = JSON.parse(await fs.readFile(path.join(root, "channels.json"), "utf8")) as {
      channels: { id: string; autoApprove?: object; allowSteps: string[] }[];
    };
    const saved = raw.channels.find((c) => c.id === id)!;
    expect(Object.keys(saved.autoApprove ?? {})).toEqual([web]);
    expect(saved.allowSteps).toEqual([]);

    const webScope = { agentDir, channelId: id, project: web };
    for (const kind of [
      "push",
      "merge",
      "branch-delete",
      "install",
      "deps",
      "env",
      "deploy",
      "external",
    ] as const) {
      expect(await readPlayStepAllowance(webScope, kind)).toBe("project");
    }
    expect(await readPlayStepAllowance(webScope, null)).toBeNull();
    expect(await readProjectAutoApprove(webScope)).toBe(true);
    // Its neighbour in the channel, and the same folder in another channel, still ask.
    expect(await readPlayStepAllowance({ ...webScope, project: api }, "deploy")).toBeNull();
    expect(await readPlayStepAllowance({ ...webScope, channelId: other }, "deploy")).toBeNull();
    expect(await readProjectAutoApprove({ ...webScope, project: api })).toBe(false);
  });

  it("turning it off brings back the granular choices; a no in the job is never overridden", async () => {
    const id = await crew();
    await updateChannel(root, id, { allowSteps: { push: true } });
    await updateChannel(root, id, { autoApprove: { folder: web, on: true } });
    const scope = { agentDir, channelId: id, project: web };
    expect(await readPlayStepAllowance(scope, "deploy", new Set(["deploy"]))).toBeNull();
    expect(await readPlayStepAllowance(scope, "deploy")).toBe("project");
    await updateChannel(root, id, { autoApprove: { folder: web, on: false } });
    expect(await readPlayStepAllowance(scope, "deploy")).toBeNull();
    expect(await readPlayStepAllowance(scope, "push")).toBe("channel");
    const [after] = await readChannels(root);
    expect(after!.autoApprove).toEqual({});
    expect(after!.allowSteps).toEqual(["push"]);
  });

  it("goes with its project, and isn't there when the project comes back", async () => {
    const id = await crew();
    await updateChannel(root, id, { autoApprove: { folder: web, on: true } });
    await removeChannelFolder(root, id, web);
    await addChannelFolder(root, id, web);
    const [ch] = await readChannels(root);
    expect(ch!.autoApprove).toEqual({});
  });

  it("can't be turned on for an objective channel, or for a folder the channel doesn't hold", async () => {
    const id = await crew();
    expect(
      (
        await updateChannel(root, id, {
          autoApprove: { folder: path.join(agentDir, "x"), on: true },
        })
      ).ok,
    ).toBe(false);
    const objective = await createObjectiveChannel(root, {
      objectiveId: "po_1",
      folders: [web],
    });
    if (!objective.ok) throw new Error(objective.error);
    const tried = await updateChannel(root, objective.value.id, {
      autoApprove: { folder: web, on: true },
    });
    expect(tried.ok).toBe(false);
    // Even a hand-edited file can't switch an objective job's approvals off.
    expect(
      playStepAllowance(
        { ...objective.value, autoApprove: { [web]: { since: "x" } } },
        web,
        "deploy",
      ),
    ).toBeNull();
  });
});

describe("sub-agents below a plain job", () => {
  const ctx = { signal: new AbortController().signal, toolCallId: "t" };
  const fakeBash = (ran: unknown[]): AgentTool => ({
    name: "bash",
    description: "bash",
    parameters: z.object({}).passthrough(),
    // A stand-in: a mocked deploy, nothing runs.
    execute: (args) => {
      ran.push(args);
      return "ran";
    },
  });

  it("follow the project's switch, read at each step, and Play's channel file is off limits", async () => {
    const id = await crew();
    const env = {
      [PLAY_JOB_GATE_ENV]: "1",
      [PLAY_CHANNEL_ENV]: id,
      [PLAY_PROJECT_ENV]: web,
      [PLAY_AGENT_DIR_ENV]: agentDir,
    };
    const ran: unknown[] = [];
    const bash = wrapToolForPlayChild(fakeBash(ran), () => web, env);
    expect(await bash.execute({ command: VERCEL }, ctx)).toMatch(/Blocked by Play.*deploy/);
    await updateChannel(root, id, { autoApprove: { folder: web, on: true } });
    expect(await bash.execute({ command: VERCEL }, ctx)).toBe("ran");
    expect(await bash.execute({ command: "stripe charges create" }, ctx)).toMatch(/Blocked/);
    expect(await bash.execute({ command: `${VERCEL} && rm -rf ~/x` }, ctx)).toMatch(
      /Blocked by Play: removing ~\/x/,
    );
    expect(
      await bash.execute({ command: `echo x > ${path.join(root, "channels.json")}` }, ctx),
    ).toMatch(/Refused by Play/);
    const denied = wrapToolForPlayChild(fakeBash(ran), () => web, {
      ...env,
      [PLAY_DENIED_ENV]: "deploy",
    });
    expect(await denied.execute({ command: VERCEL }, ctx)).toMatch(/Blocked/);
    await updateChannel(root, id, { autoApprove: { folder: web, on: false } });
    expect(await bash.execute({ command: VERCEL }, ctx)).toMatch(/Blocked/);
    expect(ran).toEqual([{ command: VERCEL }]);
  });
});
