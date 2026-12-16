import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Message } from "@prestyj/ai";
import {
  PLAY_TEST_CREDENTIALS,
  PLAY_TEST_MODEL,
  parsePlayTestScript,
  playTestMode,
  playTestResponse,
  type PlayTestScript,
} from "./test-mode.js";

const SCRIPT: PlayTestScript = {
  captain: {
    plan: {
      summary: "API then app",
      jobs: [
        { key: "api", project: "api", title: "API", text: "Add it", criteria: ["ac2"] },
        {
          key: "app",
          project: "app",
          title: "App",
          text: "Use it",
          dependsOn: ["api"],
          criteria: ["ac1"],
        },
      ],
    },
  },
  coders: {
    api: {
      steps: [
        { tool: "write", args: { file_path: "api.txt", content: "for {{objectiveId}}" } },
        {
          tool: "bash",
          args: {
            command:
              'git commit -am x -m "DAVE-Objective: {{proposalId}}" -m "Play-Objective: {{objectiveId}}"',
          },
        },
        { tool: "bash", args: { command: "git push origin {{branch}}" } },
      ],
      final: "api done",
    },
  },
};

const user = (content: string): Message => ({ role: "user", content });
const assistant = (text = "x"): Message => ({
  role: "assistant",
  content: [{ type: "text", text }],
});
const tool = (): Message => ({ role: "tool", content: [] });

const JOB = [
  "# Play job: API",
  "Work in this git worktree: /wt/api/ez-1234",
  "Branch: play/abcd1234/api (a worktree of /r/api)",
  "DAVE-Objective: 0123456789abcdef",
  "Play-Objective: po_xyz",
].join("\n");

function calls(m: Message): { name: string; args: Record<string, unknown> }[] {
  const content = (m as { content: unknown }).content as {
    type: string;
    name?: string;
    args?: Record<string, unknown>;
  }[];
  return content
    .filter((p) => p.type === "tool_call")
    .map((p) => ({ name: p.name!, args: p.args ?? {} }));
}

describe("Play test mode responses", () => {
  it("coders run their job's steps in order with placeholders filled, then answer", () => {
    const first = playTestResponse(SCRIPT, [user(JOB)]);
    expect(calls(first)).toEqual([
      { name: "write", args: { file_path: "api.txt", content: "for po_xyz" } },
    ]);
    const second = playTestResponse(SCRIPT, [user(JOB), assistant(), tool()]);
    expect(String(calls(second)[0]?.args.command)).toContain("DAVE-Objective: 0123456789abcdef");
    const third = playTestResponse(SCRIPT, [user(JOB), assistant(), tool(), assistant(), tool()]);
    expect(calls(third)[0]?.args.command).toBe("git push origin play/abcd1234/api");
    const end = playTestResponse(SCRIPT, [
      user(JOB),
      ...Array(3)
        .fill(null)
        .flatMap(() => [assistant(), tool()]),
    ]);
    expect(calls(end)).toEqual([]);
    expect(JSON.stringify(end.content)).toContain("api done");
  });

  it("the captain proposes the plan on its planning turn, then replies; other turns get Noted.", () => {
    const plan = user(
      "# Play objective po_1\n...\nPlan this objective now with propose_plan. Nothing runs...",
    );
    expect(calls(playTestResponse(SCRIPT, [plan]))[0]).toMatchObject({ name: "propose_plan" });
    expect(calls(playTestResponse(SCRIPT, [plan, assistant(), tool()]))).toEqual([]);
    expect(
      JSON.stringify(
        playTestResponse(SCRIPT, [plan, assistant(), tool(), user("Reply from api")]).content,
      ),
    ).toContain("Noted.");
  });

  it("validates scripts and stays off without both env vars", () => {
    expect(() => parsePlayTestScript("{}")).toThrow(/captain.plan.jobs/);
    expect(parsePlayTestScript(JSON.stringify(SCRIPT)).coders.api?.steps).toHaveLength(3);
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "play-test-")), "s.json");
    fs.writeFileSync(file, JSON.stringify(SCRIPT));
    expect(playTestMode({ EZ_PLAY_TEST_SCRIPT: file })).toBeNull();
  });

  it("signs the scripted provider in with a fake, non-expiring credential", () => {
    expect(PLAY_TEST_MODEL.provider).toBe("palsu");
    expect(PLAY_TEST_CREDENTIALS.expiresAt).toBeGreaterThan(Date.now() + 365 * 86_400_000);
  });

  it("runs scripted captain turns matched by their message", () => {
    const script: PlayTestScript = {
      ...SCRIPT,
      captain: {
        ...SCRIPT.captain,
        turns: [
          {
            when: "authorized the plan",
            steps: [{ tool: "request_scope", args: { projects: ["/r/web"], why: "UI" } }],
            reply: "Asked for scope.",
          },
        ],
      },
    };
    const auth = user("The operator authorized the plan for po_1.");
    expect(calls(playTestResponse(script, [auth]))[0]).toMatchObject({ name: "request_scope" });
    expect(JSON.stringify(playTestResponse(script, [auth, assistant(), tool()]).content)).toContain(
      "Asked for scope.",
    );
    expect(JSON.stringify(playTestResponse(script, [user("Reply from api")]).content)).toContain(
      "Noted.",
    );
    expect(() =>
      parsePlayTestScript(
        JSON.stringify({ ...SCRIPT, captain: { ...SCRIPT.captain, turns: [{ steps: [] }] } }),
      ),
    ).toThrow(/when and steps/);
  });
});
