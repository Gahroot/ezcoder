import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentTool } from "@prestyj/agent";
import { z } from "zod";
import {
  agentLaunch,
  classifyCommand,
  classifyMcpCall,
  classifyToolCall,
  playChildGateActive,
  playProtectedPaths,
  protectedPathHit,
  simpleCommands,
  wrapToolForPlayChild,
} from "./play-gate.js";

const cwd = path.join(os.tmpdir(), "play-gate-repo");
const worktree = path.join(os.tmpdir(), "worktrees", "repo", "ez-abc");

describe("classifyCommand: each risk class", () => {
  it.each([
    ["git push origin main", "push"],
    ["git push --force origin feature", "push"],
    ["git -C ../x push origin :old", "push"],
    ["cd repo && git push", "push"],
    ["bash -c 'git push origin HEAD'", "push"],
    ["git merge feature", "merge"],
    ["gh pr merge 12 --squash", "merge"],
    ["npm publish", "deploy"],
    ["pnpm --filter @a/b publish", "deploy"],
    ["wrangler deploy", "deploy"],
    ["vercel --prod", "deploy"],
    ["fly deploy", "deploy"],
    ["eas submit -p ios", "deploy"],
    ["eas build --auto-submit", "deploy"],
    ["gh release create v1.0.0", "deploy"],
    ["docker push me/app:1", "deploy"],
    ["terraform apply -auto-approve", "deploy"],
    ["rm -rf ~/projects", "destructive"],
    ["rm -rf /tmp/elsewhere", "destructive"],
    ["git reset --hard HEAD~1", "destructive"],
    ["git clean -fdx", "destructive"],
    ["git branch -D old", "destructive"],
    ["psql -c 'DROP TABLE users'", "destructive"],
    ["security find-generic-password -s x", "credential"],
    ["gh auth login", "credential"],
    ["npm login", "credential"],
    ["cat ~/.ssh/id_ed25519", "credential"],
    ["aws configure", "credential"],
    ["npm install left-pad", "dependency"],
    ["pnpm add -D vitest", "dependency"],
    ["pip install requests", "dependency"],
    ["cargo add serde", "dependency"],
    ["curl -X POST https://api.example.com/hook -d x=1", "external"],
    ["curl --data '{}' https://hooks.slack.com/x", "external"],
    ["gh issue create --title x", "external"],
    ["gh pr comment 4 --body hi", "external"],
    ["sendmail bob@example.com < msg", "external"],
    ["curl -d amount=100 https://api.stripe.com/v1/charges", "financial"],
  ])("%s → %s", (cmd, cls) => {
    expect(classifyCommand(cmd, cwd)?.cls).toBe(cls);
  });

  it.each([
    "git status",
    "git log --oneline -5",
    "git commit -m 'x'",
    "git fetch origin",
    "pnpm install",
    "npm ci",
    "npm run build",
    "pnpm test",
    "curl https://example.com",
    "curl -X POST http://127.0.0.1:3000/api -d x",
    "gh pr view 3",
    "gh issue list",
    "rm -rf dist",
    "ls -la",
    "echo push",
    "docker build .",
  ])("%s is not risky", (cmd) => {
    expect(classifyCommand(cmd, cwd)).toBeNull();
  });

  it("allows reset --hard, clean and merges inside the job's own worktree", () => {
    const ctx = { worktree };
    expect(classifyCommand("git reset --hard HEAD", worktree, ctx)).toBeNull();
    expect(classifyCommand("git clean -fdx", worktree, ctx)).toBeNull();
    expect(classifyCommand("git merge play/abc/api", worktree, ctx)).toBeNull();
    expect(classifyCommand("rm -rf build", worktree, ctx)).toBeNull();
    // ...but never outside it.
    expect(classifyCommand(`git -C ${cwd} reset --hard`, worktree, ctx)?.cls).toBe("destructive");
    expect(classifyCommand("git push", worktree, ctx)?.cls).toBe("push");
  });
});

describe("simpleCommands: backslashes", () => {
  it("follows bash: unquoted escapes, double quotes keep ordinary backslashes", () => {
    expect(simpleCommands("rm a\\ b; echo \"C:\\Users\\x\" '\\n'", "linux")).toEqual([
      ["rm", "a b"],
      ["echo", "C:\\Users\\x", "\\n"],
    ]);
  });

  it("keeps Windows path separators, still honouring escapes before special characters", () => {
    expect(simpleCommands("git -C C:\\work\\repo reset --hard", "win32")).toEqual([
      ["git", "-C", "C:\\work\\repo", "reset", "--hard"],
    ]);
    expect(simpleCommands("rm C:\\\\tmp\\ dir", "win32")).toEqual([["rm", "C:\\tmp dir"]]);
    expect(simpleCommands("git -C C:\\work\\repo reset --hard", "linux")).toEqual([
      ["git", "-C", "C:workrepo", "reset", "--hard"],
    ]);
  });

  it("never counts a drive-relative -C folder as the job's worktree", () => {
    expect(classifyCommand("git -C C:repo reset --hard", worktree, { worktree })?.cls).toBe(
      "destructive",
    );
  });
});

describe("classifyToolCall: edits", () => {
  let dir: string;
  afterEach(async () => {
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  });

  it("flags dependency changes in package.json but not script changes", async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "play-gate-edit-"));
    const pkg = JSON.stringify({ name: "x", scripts: { a: "1" }, dependencies: { a: "1" } });
    await fs.writeFile(path.join(dir, "package.json"), pkg);
    const scriptEdit = { file_path: "package.json", old_text: '"a":"1"}', new_text: '"a":"2"}' };
    expect(await classifyToolCall("edit", scriptEdit, dir)).toBeNull();
    const write = {
      file_path: "package.json",
      content: JSON.stringify({ name: "x", dependencies: { a: "1", b: "2" } }),
    };
    expect((await classifyToolCall("write", write, dir))?.cls).toBe("dependency");
  });

  it("flags .env edits as credential changes, not .env.example", async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "play-gate-edit-"));
    expect((await classifyToolCall("write", { file_path: ".env", content: "A=1" }, dir))?.cls).toBe(
      "credential",
    );
    expect(
      await classifyToolCall("write", { file_path: ".env.example", content: "A=" }, dir),
    ).toBeNull();
    expect(
      await classifyToolCall("write", { file_path: "src/a.ts", content: "x" }, dir),
    ).toBeNull();
  });
});

describe("classifyMcpCall", () => {
  it("classifies by tool name", () => {
    expect(classifyMcpCall("mcp__github__merge_pull_request", {})?.cls).toBe("merge");
    expect(classifyMcpCall("mcp__vercel__deploy_project", {})?.cls).toBe("deploy");
    expect(classifyMcpCall("mcp__stripe__create_payment_intent", {})?.cls).toBe("financial");
    expect(classifyMcpCall("mcp__slack__send_message", {})?.cls).toBe("external");
    expect(classifyMcpCall("mcp__db__drop_table", {})?.cls).toBe("destructive");
  });
  it("classifies a command passed as an argument", () => {
    expect(classifyMcpCall("mcp__shell__run", { command: "git push origin main" })?.cls).toBe(
      "push",
    );
  });
  it("leaves read-only tools alone", () => {
    expect(classifyMcpCall("mcp__github__get_issue", { number: 3 })).toBeNull();
    expect(classifyMcpCall("mcp__docs__search", { query: "hooks" })).toBeNull();
  });
});

describe("protected paths", () => {
  const agentDir = path.join(os.homedir(), ".ezcoder");
  const paths = playProtectedPaths(agentDir, {});

  it.each([
    [{ file_path: path.join(agentDir, "play", "service.json") }],
    [{ file_path: "~/.ezcoder/play/operators.json" }],
    [{ command: "cat $HOME/.ezcoder/play/service.json" }],
    [{ command: "ls ~/.pew2" }],
    [{ command: "cat ../../.ezcoder/play/ledger/journal.jsonl" }],
    [{ path: path.join(os.homedir(), ".pew2", "play.json") }],
    [{ command: "security find-generic-password -s dave-fathom" }],
  ])("refuses %j", (args) => {
    expect(protectedPathHit(args, cwd, paths)).not.toBeNull();
  });

  it.each([
    [{ file_path: "src/service.json" }],
    [{ command: "cat ~/.ezcoder/play/evidence/po_1.json" }],
    [{ command: "git status" }],
  ])("allows %j", (args) => {
    expect(protectedPathHit(args, cwd, paths)).toBeNull();
  });

  it("follows PEW2_HOME", () => {
    const custom = playProtectedPaths(agentDir, { PEW2_HOME: "/data/pew" });
    // A drive-less path on Windows names that folder whatever the drive.
    expect(protectedPathHit({ file_path: "/data/pew/key" }, cwd, custom)).not.toBeNull();
    expect(protectedPathHit({ command: "cat /data/pew/key" }, cwd, custom)).not.toBeNull();
    expect(protectedPathHit({ file_path: "/data/other/key" }, cwd, custom)).toBeNull();
  });

  it("matches the same folder however Windows spells it", () => {
    const home = path.join(os.tmpdir(), "PewHome");
    const custom = playProtectedPaths(agentDir, { PEW2_HOME: home });
    const key = path.join(home, "key");
    expect(protectedPathHit({ file_path: key }, cwd, custom)).not.toBeNull();
    if (process.platform === "win32") {
      // Case-insensitive, either separator, and Git Bash's /c/... form.
      expect(protectedPathHit({ file_path: key.toUpperCase() }, cwd, custom)).not.toBeNull();
      expect(protectedPathHit({ file_path: key.replace(/\\/g, "/") }, cwd, custom)).not.toBeNull();
      const msys = `/${key[0]!.toLowerCase()}${key.slice(2).replace(/\\/g, "/")}`;
      expect(protectedPathHit({ command: `cat ${msys}` }, cwd, custom)).not.toBeNull();
    } else {
      // POSIX paths are case-sensitive: another case is another folder.
      expect(
        protectedPathHit({ file_path: key.replace("PewHome", "pewhome") }, cwd, custom),
      ).toBeNull();
    }
  });
});

describe("child gate", () => {
  const ran: unknown[] = [];
  const tool = (name: string): AgentTool => ({
    name,
    description: name,
    parameters: z.object({}).passthrough(),
    execute: (args) => {
      ran.push(args);
      return "ran";
    },
  });
  const ctx = { signal: new AbortController().signal, toolCallId: "t" };

  it("refuses risky steps, protected paths, agent CLIs and fleet/goals; runs the rest", async () => {
    const bash = wrapToolForPlayChild(tool("bash"), () => cwd);
    expect(await bash.execute({ command: "git push" }, ctx)).toMatch(/Blocked by Play.*push/);
    expect(await bash.execute({ command: "cat ~/.ezcoder/play/service.json" }, ctx)).toMatch(
      /Refused by Play/,
    );
    expect(await bash.execute({ command: "ezcoder -p 'push it'" }, ctx)).toMatch(/ezcoder/);
    expect(await wrapToolForPlayChild(tool("fleet"), () => cwd).execute({}, ctx)).toMatch(
      /Blocked by Play/,
    );
    const mcp = wrapToolForPlayChild(tool("mcp__gh__merge_pr"), () => cwd);
    expect(await mcp.execute({}, ctx)).toMatch(/Blocked by Play.*merge/);
    expect(await bash.execute({ command: "git status" }, ctx)).toBe("ran");
  });

  it("reads the gate from the environment", () => {
    expect(playChildGateActive({ EZ_PLAY_JOB_GATE: "1" })).toBe(true);
    expect(playChildGateActive({})).toBe(false);
  });

  it("spots agent CLIs", () => {
    expect(agentLaunch("npx ezcoder --json 'x'")).toBe("ezcoder");
    expect(agentLaunch("FOO=1 claude -p hi")).toBe("claude");
    expect(agentLaunch("git status")).toBeNull();
  });
});
