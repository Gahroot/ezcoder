import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeRepo } from "@prestyj/engine/internal/core/fleet/__fixtures__/test-node.js";
import {
  FLEET_PROTOCOL,
  type GoalHostStatus,
} from "@prestyj/engine/internal/core/fleet/protocol.js";
import * as remoteSource from "@prestyj/engine/internal/core/fleet/remote-agent.js";
import { hostGoalOnNode } from "@prestyj/engine/internal/core/goal-fleet.js";
import {
  getGoalRun,
  loadGoalRuns,
  projectDir,
  upsertGoalRun,
} from "@prestyj/engine/internal/core/goal-store.js";
import { runGoals } from "./goals.js";

let root: string;
let nodesFile: string;
beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ez-cli-goals-")));
  process.env.EZ_GOALS_BASE = path.join(root, "goals");
  nodesFile = path.join(root, "nodes.json");
  fs.writeFileSync(
    nodesFile,
    JSON.stringify({ nodes: [{ name: "box", url: "http://box.test:7377", token: "tok" }] }),
  );
});
afterEach(() => {
  delete process.env.EZ_GOALS_BASE;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

function stubNode(goal: GoalHostStatus) {
  const posted: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL, init?: RequestInit) => {
      const route = new URL(String(input)).pathname;
      const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
      if (route === "/v1/info") {
        return json({
          ezcoderNode: true,
          protocol: FLEET_PROTOCOL,
          name: "box",
          version: "1",
          modelAuth: true,
          slots: 2,
          slotsUsed: 0,
          load: 0,
          features: ["goals"],
        });
      }
      if (route === "/v1/doctor") {
        return json({ node: "box", version: "1", protocol: FLEET_PROTOCOL, ok: true, checks: [] });
      }
      if (route === "/v1/goals" && init?.method === "POST") {
        posted.push(JSON.parse(String(init.body)));
        return json({ ...goal, state: "preparing" });
      }
      if (route.startsWith("/v1/goals/")) return json(goal);
      return json({ error: "nope" }, 404);
    }),
  );
  return posted;
}

describe("ezcoder goals", () => {
  it("hosts a goal on a node, then status shows its pushed result branch", async () => {
    const { local, sha } = makeRepo(root);
    await upsertGoalRun(local, {
      id: "g-1234567890",
      title: "Overnight",
      goal: "Do the thing",
      status: "ready",
      successCriteria: ["done"],
    });
    const goal: GoalHostStatus = {
      id: "g-1234567890",
      project: "p",
      state: "done",
      summary: "Goal passed: proven.",
      resultBranch: "ezcoder/goal/g-1234567890",
      resultSha: "0123456789abcdef",
      startedAt: new Date().toISOString(),
    };
    const posted = stubNode(goal);
    const out: string[] = [];
    const deps = { cwd: local, out: (s: string) => out.push(s), fleet: { nodesFile, pollMs: 1 } };
    await runGoals(["host", "g-1234", "--on", "box"], deps);
    expect(out[0]).toBe(
      `Goal "Overnight" now runs on box from clean commit ${sha.slice(0, 12)}. It keeps going with this computer closed; when it finishes, box pushes ezcoder/goal/g-1234567890 to origin.`,
    );
    expect(posted[0]).toMatchObject({
      id: "g-1234567890",
      resultBranch: "ezcoder/goal/g-1234567890",
      source: { sha },
      goal: { run: { id: "g-1234567890" } },
    });
    expect((await getGoalRun(local, "g-1234567890"))?.hosted?.state).toBe("preparing");

    await runGoals(["status"], deps);
    expect(out[1]).toBe(
      "[ready] Overnight (id: g-123456) — no tasks\n" +
        "    hosted on box: done — Goal passed: proven. — result branch ezcoder/goal/g-1234567890 @ 0123456789ab on origin (fetch: git fetch origin ezcoder/goal/g-1234567890)",
    );
    expect((await getGoalRun(local, "g-1234567890"))?.hosted).toMatchObject({
      node: "box",
      state: "done",
      resultSha: "0123456789abcdef",
    });
  });
});

describe("RF-026 Goal host project guard", () => {
  it("rejects a foreign ID at both entrypoints before preparing source or calling a node", async () => {
    const owner = path.join(root, "owner");
    const other = path.join(root, "other");
    fs.mkdirSync(owner);
    fs.mkdirSync(other);
    const run = await upsertGoalRun(owner, { id: "foreign-goal", title: "Foreign", goal: "test" });
    const file = path.join(projectDir(owner), "goals.json");
    const before = fs.readFileSync(file, "utf8");
    const prepare = vi
      .spyOn(remoteSource, "prepareRemoteSource")
      .mockRejectedValue(new Error("unexpected"));
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);

    await expect(runGoals(["host", "foreign"], { cwd: other })).rejects.toThrow(
      /different project/,
    );
    await expect(hostGoalOnNode({ cwd: other, run, machine: "box" })).rejects.toThrow(
      /different project/,
    );
    expect(prepare).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(fs.readFileSync(file, "utf8")).toBe(before);
    expect(fs.existsSync(projectDir(other))).toBe(false);
  });

  it("accepts a realpath alias without writing a second project record", async () => {
    const owner = path.join(root, "owner");
    const alias = path.join(root, "alias");
    fs.mkdirSync(owner);
    fs.symlinkSync(owner, alias, "junction");
    const run = await upsertGoalRun(owner, { id: "alias-goal", title: "Alias", goal: "test" });
    vi.spyOn(remoteSource, "prepareRemoteSource").mockResolvedValue({
      repoRoot: owner,
      project: "sample",
      source: { git: "https://example.invalid/sample.git", sha: "a".repeat(40) },
      patch: Buffer.alloc(0),
    });
    const posted = stubNode({
      id: run.id,
      project: "sample",
      state: "preparing",
      startedAt: new Date().toISOString(),
    });

    await runGoals(["host", run.id, "--on", "box"], {
      cwd: alias,
      out: vi.fn(),
      fleet: { nodesFile },
    });
    expect(posted).toHaveLength(1);
    expect((await loadGoalRuns(owner))[0]?.hosted?.state).toBe("preparing");
    expect(fs.existsSync(projectDir(alias))).toBe(false);
  });

  it("rejects a separate worktree and subdirectory even with the same Git metadata", async () => {
    const owner = path.join(root, "owner");
    const subdir = path.join(owner, "subdir");
    const other = path.join(root, "linked-worktree");
    const commonDir = path.join(owner, ".git");
    const gitDir = path.join(commonDir, "worktrees", "linked-worktree");
    fs.mkdirSync(gitDir, { recursive: true });
    fs.mkdirSync(subdir);
    fs.mkdirSync(other);
    fs.writeFileSync(path.join(other, ".git"), `gitdir: ${gitDir}\n`);
    fs.writeFileSync(path.join(gitDir, "commondir"), "../..\n");
    const run = await upsertGoalRun(owner, {
      id: "worktree-goal",
      title: "Worktree",
      goal: "test",
    });
    const prepare = vi
      .spyOn(remoteSource, "prepareRemoteSource")
      .mockRejectedValue(new Error("unexpected"));

    for (const cwd of [other, subdir]) {
      await expect(hostGoalOnNode({ cwd, run, machine: "box" })).rejects.toThrow(
        /different project/,
      );
    }
    expect(prepare).not.toHaveBeenCalled();
  });
});
