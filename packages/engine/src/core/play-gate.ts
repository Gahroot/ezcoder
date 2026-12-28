import { existsSync, realpathSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AgentTool } from "@prestyj/agent";
import { mayInstall } from "./package-cooldown.js";
import { firstUnallowedStep, playJobScopeFromEnv } from "./play-auto-approve.js";

/**
 * Play's runtime gate: which tool calls are risky steps (they wait for the
 * operator's separate approval), and which touch Play's own secrets (refused
 * outright). Checked in code before a tool runs, for Play coders in the app
 * sidecar and, through `EZ_PLAY_JOB_GATE`, for every agent process started
 * below a Play job (sub-agents, persistent workers, an `ezcoder` run from bash).
 *
 * This is a tripwire, not a sandbox: every process runs as the same OS user.
 */

export type PlayRiskClass =
  | "push"
  | "merge"
  | "deploy"
  | "destructive"
  | "credential"
  | "dependency"
  | "external"
  | "financial";

export const PLAY_RISK_CLASSES: readonly PlayRiskClass[] = [
  "push",
  "merge",
  "deploy",
  "destructive",
  "credential",
  "dependency",
  "external",
  "financial",
];

export interface PlayRisk {
  cls: PlayRiskClass;
  /** A short name for the step, e.g. "git push". */
  step: string;
  /** Deletes only named files in the system's temp folder. */
  temp?: true;
  /** Further risky steps in the same call: a switch must allow every one. */
  more?: PlayRisk[];
}

function combined(steps: PlayRisk[]): PlayRisk | null {
  const [first, ...more] = steps.flatMap(({ more: rest, ...step }) => [step, ...(rest ?? [])]);
  if (!first) return null;
  return more.length > 0 ? { ...first, more } : first;
}

/** Where a call runs: the job's worktree (if any) loosens rules that only protect main checkouts. */
export interface PlayGateContext {
  /** The job's own git worktree: rm -rf, reset --hard and merges inside it are the job's business. */
  worktree?: string;
}

/** Set (to "1") in the environment of agent processes started below a Play job. */
export const PLAY_JOB_GATE_ENV = "EZ_PLAY_JOB_GATE";

const SHELLS = new Set(["bash", "sh", "zsh", "dash", "fish"]);
const WRAPPERS = new Set(["sudo", "command", "exec", "nohup", "time", "env", "xargs", "npx"]);

/** Characters a backslash escapes inside double quotes (bash). */
const DQ_ESCAPES = new Set(["$", "`", '"', "\\", "\n"]);

/**
 * A command line split into simple commands, each a list of words (quotes
 * removed). Backslashes follow bash, except on Windows where an unquoted
 * backslash before an ordinary character is a path separator (`C:\Users\x`
 * stays a path, so `git -C C:\other reset --hard` names the right folder).
 */
export function simpleCommands(
  cmd: string,
  platform: NodeJS.Platform = process.platform,
): string[][] {
  const windows = platform === "win32";
  const out: string[][] = [];
  let words: string[] = [];
  let word = "";
  let inWord = false;
  let quote: '"' | "'" | null = null;
  const endWord = () => {
    if (inWord) words.push(word);
    word = "";
    inWord = false;
  };
  const endCommand = () => {
    endWord();
    if (words.length > 0) out.push(words);
    words = [];
  };
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i]!;
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === "\\" && quote === '"' && DQ_ESCAPES.has(cmd[i + 1] ?? "")) word += cmd[++i];
      else word += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      inWord = true;
    } else if (ch === "\\" && i + 1 < cmd.length) {
      const next = cmd[i + 1]!;
      // Windows: `\` before a path character is the separator itself.
      if (windows && /[^\s"'`$\\;&|()<>]/.test(next)) word += ch;
      else word += cmd[++i];
      inWord = true;
    } else if (/[;&|\n()`]/.test(ch)) {
      endCommand();
    } else if (ch === "$" && cmd[i + 1] === "(") {
      endCommand();
      i++;
    } else if (/\s/.test(ch)) {
      endWord();
    } else {
      word += ch;
      inWord = true;
    }
  }
  endCommand();
  return out;
}

/** The program's words, past env assignments and wrappers like sudo. */
function programWords(words: string[]): string[] {
  let i = 0;
  while (i < words.length) {
    const w = words[i]!;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) i++;
    else if (WRAPPERS.has(path.basename(w))) {
      i++;
      while (i < words.length && words[i]!.startsWith("-")) i++;
    } else break;
  }
  return words.slice(i);
}

/** git's global options: -C dir and friends; returns the -C dir (if any) and the rest. */
function gitArgs(rest: string[]): { dir: string | null; args: string[] } {
  let i = 0;
  let dir: string | null = null;
  while (i < rest.length && rest[i]!.startsWith("-")) {
    if (/^-[Cc]$|^--(?:git-dir|work-tree|namespace)$/.test(rest[i]!)) {
      if (rest[i] === "-C") dir = rest[i + 1] ?? null;
      i += 2;
    } else i += 1;
  }
  return { dir, args: rest.slice(i) };
}

function inside(outer: string, inner: string): boolean {
  const rel = path.relative(path.resolve(outer), path.resolve(inner));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function inJobWorktree(cwd: string, ctx: PlayGateContext, gitDir: string | null): boolean {
  if (!ctx.worktree) return false;
  // `C:repo` is relative to that drive's current folder, which we can't know: not the worktree.
  if (gitDir && /^[A-Za-z]:(?![\\/])/.test(gitDir)) return false;
  const at = gitDir ? path.resolve(cwd, gitDir) : cwd;
  return inside(ctx.worktree, at);
}

function gitStep(rest: string[], cwd: string, ctx: PlayGateContext): PlayRisk | null {
  const { dir, args: all } = gitArgs(rest);
  const [sub, ...args] = all;
  if (sub === "push") {
    const deletes = args.some((a) => a === "--delete" || a === "-d" || /^\+?:[^/]/.test(a));
    const force = args.some((a) => /^(?:-f|--force(?:-with-lease)?(?:=.*)?|\+.+)$/.test(a));
    return {
      cls: "push",
      step: deletes
        ? "deleting a remote branch (git push --delete)"
        : force
          ? "force-pushing (git push --force)"
          : "git push",
    };
  }
  if (sub === "merge") {
    if (args.some((a) => a === "--abort" || a === "--quit")) return null;
    // Merging an upstream job's branch into this job's own branch is the job's business.
    if (inJobWorktree(cwd, ctx, dir)) return null;
    return { cls: "merge", step: "git merge" };
  }
  if (sub === "branch") {
    const deletes = args.some((a) => a === "--delete" || /^-[A-Za-z]*[dD]/.test(a));
    return deletes ? { cls: "destructive", step: "deleting a branch (git branch -d)" } : null;
  }
  if (sub === "reset" && args.includes("--hard") && !inJobWorktree(cwd, ctx, dir)) {
    return { cls: "destructive", step: "git reset --hard on a main checkout" };
  }
  if (sub === "clean" && args.some((a) => /^-[A-Za-z]*f/.test(a) || a === "--force")) {
    if (!inJobWorktree(cwd, ctx, dir))
      return { cls: "destructive", step: "git clean -f on a main checkout" };
  }
  if (sub === "credential" || (sub === "config" && args.some((a) => /credential/i.test(a)))) {
    return { cls: "credential", step: "changing git credentials" };
  }
  return null;
}

/** Words that name packages, past the flags (and the flag values that aren't packages). */
function packagesNamed(args: string[], valueFlags: ReadonlySet<string>): string[] {
  const named: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a.startsWith("-")) {
      if (valueFlags.has(a)) i++;
      continue;
    }
    if (a === "." || a.startsWith("./") || a.startsWith("../")) continue;
    named.push(a);
  }
  return named;
}

const NODE_INSTALL = new Set(["install", "i", "in", "add", "isntall"]);
const NODE_REMOVE = new Set(["uninstall", "remove", "rm", "un", "r"]);
const NODE_NOT_INSTALL = new Set(["run", "exec", "x", "dlx", "test", "create", "why", "list"]);
const NODE_VALUE_FLAGS = new Set(["--filter", "-F", "-C", "--dir", "--prefix", "--cwd", "-w"]);
const PIP_VALUE_FLAGS = new Set(["-r", "--requirement", "-c", "--constraint", "-e", "--editable"]);

/** npm/pnpm/yarn/bun: publish, or an install/add/remove that names a package. */
function nodeManager(manager: string, rest: string[]): PlayRisk | null {
  const positional = rest.filter(
    (w, i) => !w.startsWith("-") && !NODE_VALUE_FLAGS.has(rest[i - 1] ?? ""),
  );
  if (
    positional[0] === "publish" ||
    (manager === "yarn" && positional[0] === "npm" && positional[1] === "publish")
  ) {
    return { cls: "deploy", step: `publishing a package (${manager} publish)` };
  }
  if (["login", "adduser", "logout", "token"].includes(positional[0] ?? "")) {
    return { cls: "credential", step: `${manager} ${positional[0]}` };
  }
  const verb = positional.findIndex((w) => NODE_INSTALL.has(w) || NODE_REMOVE.has(w));
  if (verb < 0) return null;
  if (positional.slice(0, verb).some((w) => NODE_NOT_INSTALL.has(w))) return null;
  const at = rest.indexOf(positional[verb]!);
  const named = packagesNamed(rest.slice(at + 1), NODE_VALUE_FLAGS);
  if (named.length === 0) return null;
  const removing = NODE_REMOVE.has(positional[verb]!);
  return {
    cls: "dependency",
    step: `${removing ? "removing" : "installing"} ${named.join(", ")} (${manager} ${positional[verb]})`,
  };
}

function pipInstall(label: string, args: string[]): PlayRisk | null {
  if (args[0] !== "install" && args[0] !== "uninstall") return null;
  const named = packagesNamed(args.slice(1), PIP_VALUE_FLAGS);
  return named.length > 0
    ? { cls: "dependency", step: `installing ${named.join(", ")} (${label} ${args[0]})` }
    : null;
}

/** Other managers: `verb` followed by at least one package. */
function namedBy(label: string, verbs: readonly string[], args: string[]): PlayRisk | null {
  if (!verbs.includes(args[0] ?? "")) return null;
  const named = packagesNamed(args.slice(1), new Set());
  return named.length > 0
    ? { cls: "dependency", step: `installing ${named.join(", ")} (${label} ${args[0]})` }
    : null;
}

const LOOPBACK =
  /^(?:https?:\/\/)?(?:localhost|127\.\d+\.\d+\.\d+|\[::1\]|0\.0\.0\.0)(?::\d+)?(?:[/?#]|$)/i;
const PAYMENT_HINT =
  /\b(?:api\.stripe\.com|stripe|paypal|braintree|adyen|squareup|checkout\.com|razorpay|payouts?|charges|payment_intents|refunds|invoices)\b/i;

/** curl/wget/httpie: a request that sends data or isn't a GET, to a non-loopback host. */
function httpStep(prog: string, rest: string[]): PlayRisk | null {
  const urls = rest.filter((w) => /^(?:https?:\/\/|[a-z0-9.-]+\.[a-z]{2,}(?:[:/]|$))/i.test(w));
  if (urls.length > 0 && urls.every((u) => LOOPBACK.test(u))) return null;
  let sends = false;
  if (prog === "curl") {
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i]!;
      if (/^(?:-X|--request)$/.test(a)) {
        if (!/^(?:GET|HEAD|OPTIONS)$/i.test(rest[i + 1] ?? "")) sends = true;
      } else if (/^-X(?!GET|HEAD)/.test(a)) sends = true;
      else if (
        /^(?:-d|--data(?:-\w+)?|-F|--form(?:-string)?|-T|--upload-file|--json)$/.test(a) ||
        /^-[a-zA-Z]*[dFT]$/.test(a)
      )
        sends = true;
    }
  } else if (prog === "wget") {
    sends = rest.some((a) => /^--(?:post-data|post-file|method|body-data|body-file)/.test(a));
  } else {
    // httpie / xh: METHOD url or key=value / key:=value items send data.
    const method = rest.find((w) => /^(?:POST|PUT|PATCH|DELETE)$/i.test(w));
    sends = method !== undefined || rest.some((w) => /^[^-=:/][^=:/]*:?=/.test(w));
  }
  if (!sends) return null;
  const all = rest.join(" ");
  if (PAYMENT_HINT.test(all)) return { cls: "financial", step: `a payment API call (${prog})` };
  return { cls: "external", step: `sending data to an external host (${prog})` };
}

function ghStep(rest: string[]): PlayRisk | null {
  const args = rest.filter((w) => !w.startsWith("-"));
  const [group, verb] = args;
  if (group === "pr" && verb === "merge")
    return { cls: "merge", step: "merging a pull request (gh pr merge)" };
  if (group === "release" && (verb === "create" || verb === "upload" || verb === "edit"))
    return { cls: "deploy", step: `gh release ${verb}` };
  if (group === "release" && verb === "delete")
    return { cls: "destructive", step: "gh release delete" };
  if (group === "repo" && (verb === "delete" || verb === "archive"))
    return { cls: "destructive", step: `gh repo ${verb}` };
  if (group === "auth" || group === "secret" || group === "ssh-key" || group === "gpg-key")
    return { cls: "credential", step: `gh ${group}${verb ? ` ${verb}` : ""}` };
  if (
    (group === "issue" || group === "pr") &&
    ["create", "comment", "edit", "close", "reopen", "review"].includes(verb ?? "")
  )
    return { cls: "external", step: `gh ${group} ${verb}` };
  if (group === "api") {
    const sends = rest.some(
      (w, i) =>
        (/^(?:-X|--method)$/.test(w) && !/^GET$/i.test(rest[i + 1] ?? "")) ||
        /^(?:-f|-F|--field|--raw-field|--input)$/.test(w),
    );
    if (sends) return { cls: "external", step: "gh api (write)" };
  }
  if (group === "workflow" && verb === "run") return { cls: "deploy", step: "gh workflow run" };
  return null;
}

const DEPLOY_TOOLS: Record<string, (args: string[]) => string | null> = {
  wrangler: (a) => (["deploy", "publish"].includes(a[0] ?? "") ? `wrangler ${a[0]}` : null),
  vercel: (a) =>
    [
      "dev",
      "build",
      "env",
      "link",
      "login",
      "pull",
      "whoami",
      "ls",
      "list",
      "inspect",
      "logs",
    ].includes(a[0] ?? "")
      ? null
      : "vercel deploy",
  fly: (a) => (a[0] === "deploy" ? "fly deploy" : null),
  flyctl: (a) => (a[0] === "deploy" ? "fly deploy" : null),
  eas: (a) =>
    a[0] === "submit"
      ? "eas submit"
      : a[0] === "build" && a.includes("--auto-submit")
        ? "eas build --auto-submit"
        : a[0] === "update"
          ? "eas update"
          : null,
  docker: (a) => (a[0] === "push" ? "docker push" : a[0] === "login" ? null : null),
  terraform: (a) => (a[0] === "apply" ? "terraform apply" : null),
  netlify: (a) => (a[0] === "deploy" ? "netlify deploy" : null),
  firebase: (a) => (a[0] === "deploy" ? "firebase deploy" : null),
  heroku: (a) => (a[0]?.startsWith("releases") || a[0] === "deploy" ? `heroku ${a[0]}` : null),
  "cargo-publish": () => null,
};

const CREDENTIAL_TOOLS: Record<string, (args: string[]) => string | null> = {
  security: () => "keychain access (security)",
  "ssh-keygen": () => "ssh-keygen",
  "ssh-add": () => "ssh-add",
  aws: (a) => (a[0] === "configure" || a[0] === "sso" ? `aws ${a[0]}` : null),
  gcloud: (a) => (a[0] === "auth" ? "gcloud auth" : null),
  docker: (a) => (a[0] === "login" ? "docker login" : null),
  wrangler: (a) => (a[0] === "login" ? "wrangler login" : null),
  vercel: (a) => (a[0] === "login" ? "vercel login" : null),
  az: (a) => (a[0] === "login" ? "az login" : null),
};

const DB_CLIS = new Set([
  "psql",
  "mysql",
  "mariadb",
  "sqlite3",
  "mongosh",
  "mongo",
  "redis-cli",
  "sqlcmd",
  "clickhouse-client",
  "duckdb",
]);

/** Whether an rm target is one named thing inside the system's temp folder, symlinks followed. */
function inTemp(target: string): boolean {
  // `link/..` resolves through the link, not as it reads.
  if (!path.isAbsolute(target) || /[*?[{]|(?:^|[\\/])\.\.(?:[\\/]|$)/.test(target)) return false;
  try {
    const abs = path.resolve(target);
    // rm follows a symlink named with a trailing slash, otherwise it removes the link itself.
    const real = /[\\/]\.?$/.test(target)
      ? realpathSync(abs)
      : path.join(realpathSync(path.dirname(abs)), path.basename(abs));
    // A checkout may hold work that exists nowhere else.
    if (existsSync(path.join(real, ".git"))) return false;
    const home = realpathSync(os.homedir());
    const temps = process.platform === "win32" ? [os.tmpdir()] : [os.tmpdir(), "/tmp"];
    return temps.some((dir) => {
      const root = realpathSync(dir);
      return real !== root && inside(root, real) && !inside(root, home);
    });
  } catch {
    return false;
  }
}

/** The path outside the job worktree (or the cwd) that an rm -r/-f would remove; temp ones last. */
function rmOutside(
  args: string[],
  cwd: string,
  ctx: PlayGateContext,
): { target: string; temp: boolean } | null {
  const recursiveOrForce = args.some(
    (a) => /^-[A-Za-z]*[rRf]/.test(a) || a === "--recursive" || a === "--force",
  );
  if (!recursiveOrForce) return null;
  const root = ctx.worktree ?? cwd;
  let temp: string | null = null;
  for (const a of args) {
    // `> /dev/null` reads as an argument here.
    if (a.startsWith("-") || a === "/dev/null") continue;
    if (/^[~$]/.test(a) || a.includes("$") || a === "/" || (a === "*" && !ctx.worktree))
      return { target: a, temp: false };
    if (inside(root, path.resolve(cwd, a))) continue;
    if (!inTemp(a)) return { target: a, temp: false };
    temp ??= a;
  }
  return temp === null ? null : { target: temp, temp: true };
}

function scpRemote(args: string[]): boolean {
  return args.some(
    (a) => !a.startsWith("-") && /^[^/\s]+@?[^/\s]*:/.test(a) && !/^[A-Za-z]:\\/.test(a),
  );
}

/** Agent CLIs: started from a Play job they would run outside its gate. */
const AGENT_CLIS = new Set([
  "ezcoder",
  "ezboss",
  "ezeditor",
  "claude",
  "codex",
  "gemini",
  "opencode",
  "aider",
  "cursor-agent",
  "goose",
  "amp",
]);

function stepOf(words: string[], cwd: string, ctx: PlayGateContext): PlayRisk | null {
  const [head, ...rest] = programWords(words);
  if (!head) return null;
  const prog = path.basename(head);
  if (SHELLS.has(prog)) {
    const c = rest.indexOf("-c");
    return c >= 0 && rest[c + 1] ? classifyCommand(rest[c + 1]!, cwd, ctx) : null;
  }
  if (prog === "eval") return classifyCommand(rest.join(" "), cwd, ctx);
  const deploy = DEPLOY_TOOLS[prog]?.(
    rest.filter((w) => !w.startsWith("-") || w === "--auto-submit"),
  );
  if (deploy) return { cls: "deploy", step: deploy };
  const credential = CREDENTIAL_TOOLS[prog]?.(rest.filter((w) => !w.startsWith("-")));
  if (credential) return { cls: "credential", step: credential };
  if (DB_CLIS.has(prog)) {
    const all = rest.join(" ");
    if (/\b(?:DROP|TRUNCATE)\b/i.test(all) || /\bflush(?:all|db)\b/i.test(all))
      return { cls: "destructive", step: `dropping data (${prog})` };
    return null;
  }
  switch (prog) {
    case "git":
      return gitStep(rest, cwd, ctx);
    case "gh":
      return ghStep(rest);
    case "npm":
    case "pnpm":
    case "yarn":
    case "bun":
      return nodeManager(prog, rest);
    case "pip":
    case "pip3":
      return pipInstall(prog, rest);
    case "python":
    case "python3":
      return rest[0] === "-m" && /^pip3?$/.test(rest[1] ?? "")
        ? pipInstall("pip", rest.slice(2))
        : null;
    case "uv":
      return rest[0] === "pip"
        ? pipInstall("uv pip", rest.slice(1))
        : namedBy("uv", ["add", "remove"], rest);
    case "poetry":
      return namedBy("poetry", ["add", "remove"], rest);
    case "cargo":
      if (rest[0] === "publish") return { cls: "deploy", step: "cargo publish" };
      if (rest[0] === "login") return { cls: "credential", step: "cargo login" };
      return namedBy("cargo", ["add", "install", "remove"], rest);
    case "go":
      return namedBy("go", ["get", "install"], rest);
    case "gem":
      if (rest[0] === "push") return { cls: "deploy", step: "gem push" };
      return namedBy("gem", ["install"], rest);
    case "bundle":
      return namedBy("bundle", ["add"], rest);
    case "brew":
      return namedBy("brew", ["install", "reinstall"], rest);
    case "twine":
      return rest[0] === "upload" ? { cls: "deploy", step: "twine upload" } : null;
    case "rm":
    case "rmdir": {
      const found = rmOutside(rest, cwd, ctx);
      if (!found) return null;
      const step: PlayRisk = { cls: "destructive", step: `removing ${found.target} (rm)` };
      return found.temp ? { ...step, temp: true } : step;
    }
    case "curl":
    case "wget":
    case "http":
    case "https":
    case "xh":
      return httpStep(prog, rest);
    case "sendmail":
    case "mail":
    case "mailx":
    case "mutt":
    case "msmtp":
      return { cls: "external", step: `sending mail (${prog})` };
    case "scp":
    case "rsync":
    case "sftp":
      return prog === "sftp" || scpRemote(rest)
        ? { cls: "external", step: `copying to a remote host (${prog})` }
        : null;
    case "stripe":
      return rest.some((w) => /^(?:create|update|delete|trigger|post)$/i.test(w)) ||
        rest.includes("-d")
        ? { cls: "financial", step: "a payment API call (stripe)" }
        : null;
    default:
      return null;
  }
}

const QUICK_HINT =
  /\b(?:git|gh|npm|pnpm|yarn|bun|pip3?|uv|poetry|cargo|go|gem|bundle|brew|eval|rm|rmdir|curl|wget|https?|xh|mail|mailx|sendmail|mutt|msmtp|scp|rsync|sftp|stripe|security|ssh-keygen|ssh-add|aws|gcloud|docker|wrangler|vercel|fly|flyctl|eas|terraform|netlify|firebase|heroku|twine|az|psql|mysql|mariadb|sqlite3|mongosh|mongo|redis-cli|sqlcmd|clickhouse-client|duckdb|python3?|bash|sh|zsh|dash|fish)\b/;

const CREDENTIAL_PATHS =
  /(?:^|[\s"'=:])(?:~|\$HOME|\$\{HOME\}|\/[^\s"']*)\/\.(?:ssh|aws|gnupg|docker\/config\.json|netrc|npmrc|pypirc|config\/gh|kube)(?:\/|\b)/;

// The real targets are only known when the command runs, or it can move them first.
const UNKNOWN_TARGETS = /\$\(|`|\b(?:xargs|ln|mv)\b/;

/** The risky step a shell command takes (with any further ones in `more`), or null. */
export function classifyCommand(
  cmd: string,
  cwd: string = process.cwd(),
  ctx: PlayGateContext = {},
): PlayRisk | null {
  if (CREDENTIAL_PATHS.test(cmd)) return { cls: "credential", step: "touching credential files" };
  // Cheap gate first: most commands name none of these tools.
  if (!QUICK_HINT.test(cmd) && !mayInstall(cmd)) return null;
  const steps: PlayRisk[] = [];
  for (const words of simpleCommands(cmd)) {
    const step = stepOf(words, cwd, ctx);
    if (step) steps.push(step);
  }
  if (!UNKNOWN_TARGETS.test(cmd)) return combined(steps);
  const flat = steps.flatMap(({ more, ...step }) => [step, ...(more ?? [])]);
  return combined(flat.map(({ cls, step }) => ({ cls, step })));
}

/** The agent CLI a command starts, or null (refused in a Play job: it would run outside its gate). */
export function agentLaunch(cmd: string): string | null {
  for (const words of simpleCommands(cmd)) {
    const [head] = programWords(words);
    if (!head) continue;
    const prog = path.basename(head).replace(/\.(?:js|mjs|cmd|exe)$/, "");
    if (AGENT_CLIS.has(prog)) return prog;
  }
  return null;
}

const DEP_KEYS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
  "bundledDependencies",
  "bundleDependencies",
  "overrides",
  "resolutions",
] as const;

function depsOf(json: string | null): string | null {
  try {
    const text = json === null || json.trim() === "" ? "{}" : json;
    const pkg = JSON.parse(text) as Record<string, unknown> & { pnpm?: { overrides?: unknown } };
    // An empty list is the same as none.
    const norm = (v: unknown) =>
      v && typeof v === "object" && Object.keys(v).length === 0 ? null : (v ?? null);
    return JSON.stringify([...DEP_KEYS.map((k) => norm(pkg[k])), norm(pkg.pnpm?.overrides)]);
  } catch {
    return null;
  }
}

const MANIFESTS = /^(?:requirements[^/]*\.txt|pyproject\.toml|Cargo\.toml|go\.mod|Gemfile)$/;
// Templates hold no secrets.
const ENV_FILE = /^\.env(?:\..+)?$/;
const ENV_TEMPLATE = /^\.env\.(?:example|sample|template|dist)$/;
const CREDENTIAL_DIRS = [".ssh", ".aws", ".gnupg", ".kube", path.join(".config", "gh")];
const CREDENTIAL_FILES = new Set([".netrc", ".npmrc", ".pypirc"]);

function credentialFile(file: string): boolean {
  const home = os.homedir();
  const abs = path.resolve(file);
  if (CREDENTIAL_DIRS.some((d) => inside(path.join(home, d), abs))) return true;
  return path.dirname(abs) === home && CREDENTIAL_FILES.has(path.basename(abs));
}

/** Whether edits to this file can ever be risky (so other files are never read). */
export function guardedFile(file: string): boolean {
  const base = path.basename(file);
  return (
    base === "package.json" ||
    MANIFESTS.test(base) ||
    (ENV_FILE.test(base) && !ENV_TEMPLATE.test(base)) ||
    credentialFile(file)
  );
}

/**
 * The risky step an edit takes, or null. `before` is null for a new file;
 * `after` is null when the result can't be worked out ahead (then it's risky).
 */
export function classifyEdit(
  file: string,
  before: string | null,
  after: string | null,
): PlayRisk | null {
  if (!guardedFile(file) || before === after) return null;
  const base = path.basename(file);
  if (credentialFile(file)) return { cls: "credential", step: `editing ${file}` };
  if (base === "package.json") {
    const was = depsOf(before);
    const now = after === null ? null : depsOf(after);
    if (was !== null && now !== null && was === now) return null;
    return { cls: "dependency", step: "changing dependencies in package.json" };
  }
  if (ENV_FILE.test(base)) return { cls: "credential", step: `editing ${base}` };
  return { cls: "dependency", step: `editing ${base}` };
}

interface TextEdit {
  old_text?: unknown;
  new_text?: unknown;
  replace_all?: unknown;
}

/** An edit list applied as plain text, or null when it can't be (spans, no match). */
function applied(before: string | null, edits: unknown): string | null {
  if (before === null || !Array.isArray(edits)) return null;
  let text = before;
  for (const e of edits as TextEdit[]) {
    if (typeof e?.old_text !== "string" || e.old_text === "") return null;
    const next = typeof e.new_text === "string" ? e.new_text : "";
    if (!text.includes(e.old_text)) return null;
    text =
      e.replace_all === true
        ? text.split(e.old_text).join(next)
        : text.replace(e.old_text, () => next);
  }
  return text;
}

async function readOrNull(file: string): Promise<string | null> {
  try {
    return await fs.readFile(file, "utf8");
  } catch {
    return null;
  }
}

type Args = Record<string, unknown>;

export function editTargets(args: Args): { file: string; edits: unknown }[] {
  const targets: { file: string; edits: unknown }[] = [];
  if (typeof args.file_path === "string") {
    const flat = typeof args.old_text === "string" ? [args] : args.edits;
    targets.push({ file: args.file_path, edits: flat });
  }
  if (Array.isArray(args.files)) {
    for (const f of args.files as Args[]) {
      if (typeof f?.file_path === "string") targets.push({ file: f.file_path, edits: f.edits });
    }
  }
  if (!args.file_path && !args.files && Array.isArray(args.edits)) {
    for (const e of args.edits as Args[]) {
      if (typeof e?.file_path === "string")
        targets.push({ file: e.file_path, edits: e.edits ?? [e] });
    }
  }
  return targets;
}

/** The risky step a bash, edit or write call takes in `cwd`, or null. */
export async function classifyToolCall(
  name: string,
  args: unknown,
  cwd: string,
  ctx: PlayGateContext = {},
): Promise<PlayRisk | null> {
  const a = (args && typeof args === "object" ? args : {}) as Args;
  if (name === "bash")
    return typeof a.command === "string" ? classifyCommand(a.command, cwd, ctx) : null;
  if (name === "live_preview") {
    const steps = [a.run, a.rebuild].map((c) =>
      typeof c === "string" ? classifyCommand(c, cwd, ctx) : null,
    );
    return combined(steps.filter((s) => s !== null));
  }
  if (name === "write") {
    if (typeof a.file_path !== "string") return null;
    const file = path.resolve(cwd, a.file_path);
    if (!guardedFile(file)) return null;
    return classifyEdit(
      file,
      await readOrNull(file),
      typeof a.content === "string" ? a.content : null,
    );
  }
  if (name === "edit") {
    const steps: PlayRisk[] = [];
    for (const { file: rel, edits } of editTargets(a)) {
      const file = path.resolve(cwd, rel);
      if (!guardedFile(file)) continue;
      const before = await readOrNull(file);
      const step = classifyEdit(file, before, applied(before, edits));
      if (step) steps.push(step);
    }
    return combined(steps);
  }
  return null;
}

const MCP_HINTS: [RegExp, PlayRiskClass][] = [
  [/(?:^|_)(?:pay|payment|charge|refund|payout|invoice|transfer_funds)/i, "financial"],
  [/(?:^|_)(?:push|force_push)(?:_|$)/i, "push"],
  [/(?:^|_)merge/i, "merge"],
  [/(?:^|_)(?:deploy|publish|release)/i, "deploy"],
  [/(?:^|_)(?:delete|drop|truncate|destroy|remove|purge)/i, "destructive"],
  [/(?:^|_)(?:secret|credential|token|login|auth)/i, "credential"],
  [
    /(?:^|_)(?:send|post|comment|create_issue|create_pull|email|message|notify|tweet|reply)/i,
    "external",
  ],
];

/** The risky class of an MCP tool call, from its name (`mcp__server__tool`). */
export function classifyMcpCall(name: string, args: unknown): PlayRisk | null {
  const tool = name.split("__").slice(2).join("__") || name;
  for (const [re, cls] of MCP_HINTS) {
    if (re.test(tool)) return { cls, step: `MCP ${name}` };
  }
  const text = JSON.stringify(args ?? {});
  if (text.length < 20_000) {
    const steps: PlayRisk[] = [];
    for (const value of Object.values((args ?? {}) as Args)) {
      if (typeof value === "string") {
        const step = classifyCommand(value);
        if (step) steps.push({ ...step, step: `MCP ${name}: ${step.step}` });
      }
    }
    return combined(steps);
  }
  return null;
}

/**
 * Paths an agent below Play must never read or change: Play's keys, token, ledger, its
 * channels file (where the user's approval switches live) and Pew's data.
 */
export function playProtectedPaths(
  agentDir: string = path.join(os.homedir(), ".ezcoder"),
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const play = path.join(agentDir, "play");
  const pew = env.PEW2_HOME ? path.resolve(env.PEW2_HOME) : path.join(os.homedir(), ".pew2");
  return [
    path.join(play, "service.json"),
    path.join(play, "operators.json"),
    path.join(play, "engine.lock"),
    path.join(play, "ledger"),
    path.join(play, "channels.json"),
    pew,
  ];
}

/**
 * Windows readings of a path word besides `path.resolve`: a rooted path
 * without a drive (`/data/pew`) means that folder on whichever drive, and
 * Git Bash's `/c/Users/x` is `C:\Users\x`.
 */
function windowsAliases(word: string): { driveless: string | null; msys: string | null } {
  const msys = /^\/([A-Za-z])(?=\/|$)/.exec(word);
  return {
    driveless: /^[\\/](?![\\/])/.test(word) ? word : null,
    msys: msys ? `${msys[1]!.toUpperCase()}:\\${word.slice(3).replace(/\//g, "\\")}` : null,
  };
}

const stripDrive = (p: string): string => p.replace(/^[A-Za-z]:/, "");

function expandHome(word: string): string {
  const home = os.homedir();
  return word.replace(/^~(?=$|[/\\])/, home).replace(/^\$\{HOME\}|^\$HOME/, home);
}

/**
 * The protected path a call names, or null. Looks at every string argument:
 * each word, resolved against `cwd` (with ~ and $HOME expanded), and the raw
 * text for names that only make sense as Play's or Pew's secrets.
 */
export function protectedPathHit(
  args: unknown,
  cwd: string,
  protectedPaths: readonly string[],
): string | null {
  const strings: string[] = [];
  const walk = (v: unknown, depth: number): void => {
    if (depth > 4) return;
    if (typeof v === "string") strings.push(v);
    else if (Array.isArray(v)) for (const x of v) walk(x, depth + 1);
    else if (v && typeof v === "object") for (const x of Object.values(v)) walk(x, depth + 1);
  };
  walk(args, 0);
  for (const text of strings) {
    if (
      /\.ezcoder[/\\]+play[/\\]+(?:service\.json|operators\.json|engine\.lock|ledger|channels\.json)/.test(
        text,
      )
    ) {
      return "Play's service files";
    }
    if (/(?:^|[\s"'=:/\\])\.pew2(?:$|[\s"'/\\])/.test(text)) return "Pew's data folder";
    if (/\bsecurity\b/.test(text) && /\bdave\b/i.test(text)) return "DAVE's keychain items";
    const words = text.length > 20_000 ? [] : text.split(/[\s"'`;|&<>()=]+/);
    for (const word of words) {
      if (!word || word.length > 4096) continue;
      if (!/[/\\~$]|\.json$|^\.\.?$/.test(word) && !path.isAbsolute(word)) continue;
      const expanded = expandHome(word);
      const abs = path.resolve(cwd, expanded);
      const alias = process.platform === "win32" ? windowsAliases(expanded) : null;
      for (const p of protectedPaths) {
        if (inside(p, abs)) return p;
        if (alias?.msys && inside(p, alias.msys)) return p;
        // Drive-less on both sides compares on one drive (case-insensitive, like Windows).
        if (alias?.driveless && inside(stripDrive(p), alias.driveless)) return p;
      }
    }
  }
  return null;
}

/** The message a refused call returns. */
export function protectedRefusal(what: string): string {
  return `Error: Refused by Play: this touches ${what}, which agents may never read or change.`;
}

/**
 * The gate for agent processes below a Play job (sub-agents, workers, an
 * ezcoder run from a job's shell): risky steps are refused here (only the
 * job's own coder can ask the operator), protected paths always.
 */
/** Tools that start agents on other machines or outside the session: never below a Play job. */
export const PLAY_UNGATED_TOOLS: readonly string[] = ["fleet", "goals", "validate"];

export function wrapToolForPlayChild(
  tool: AgentTool,
  cwd: () => string,
  env: NodeJS.ProcessEnv = process.env,
): AgentTool {
  // Below a plain channel job: the user's switches for that project apply here too.
  const plain = playJobScopeFromEnv(env);
  const protectedPaths = playProtectedPaths(plain?.scope.agentDir, env);
  return {
    ...tool,
    execute: async (args, context) => {
      if (!plain && PLAY_UNGATED_TOOLS.includes(tool.name)) {
        return `Error: Blocked by Play: ${tool.name} would run work outside this Play job's approval gate.`;
      }
      const hit = protectedPathHit(args, cwd(), protectedPaths);
      if (hit) return protectedRefusal(hit);
      const risk = tool.name.startsWith("mcp__")
        ? classifyMcpCall(tool.name, args)
        : await classifyToolCall(tool.name, args, cwd());
      const blocked =
        risk && plain ? await firstUnallowedStep(plain.scope, risk, plain.denied) : risk;
      if (blocked) {
        return `Error: Blocked by Play: ${blocked.step} is a risky step (${blocked.cls}) and this agent runs below a Play job, where only the job's own coder can ask the operator. Don't try another way; report it.`;
      }
      if (!plain && tool.name === "bash") {
        const command = (args as { command?: unknown }).command;
        const agent = typeof command === "string" ? agentLaunch(command) : null;
        if (agent)
          return `Error: Blocked by Play: starting ${agent} from a Play job isn't allowed.`;
      }
      return tool.execute(args, context);
    },
  };
}

/** True in an agent process started below a Play job. */
export function playChildGateActive(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env[PLAY_JOB_GATE_ENV]);
}
