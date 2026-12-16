import type { SubAgentSnapshot } from "@prestyj/engine/internal/core/subagent-manager.js";
import type { FleetJob } from "@prestyj/engine/internal/core/fleet/types.js";
import type { FleetJobSpec } from "@prestyj/engine/internal/core/fleet/project-config.js";
import {
  CHECK_TIMEOUT_MS,
  checkLabel,
  outputTail,
  type CheckResult,
  type FixCheck,
} from "./fix-all-checks.js";
import type { FixAllPromptResult } from "./fix-all-runner.js";

// Fix all on the fleet: when a paired node can take work now (`pickNode`, the app's
// defaultOverflowMachine), a fix runs there as a remote sub-agent (its edits come back into the
// run's folder before its turn ends) and its checks run there as one fleet job. With no node, or
// when the fleet fails to start the work, everything runs here exactly as before.

type Log = (level: "INFO" | "WARN", message: string, data?: Record<string, string>) => void;

/** How long a fix on a node may take before it's stopped and counted as failed. */
export const FLEET_FIX_WAIT_MS = 90 * 60_000;

export interface FleetFixDeps {
  /** A fleet node that can take this folder's work now, or undefined (run here). */
  pickNode(root: string): Promise<string | undefined>;
  /** The run's folder (the checkout root of the session). */
  root(): Promise<string>;
  spawn(
    taskName: string,
    task: string,
    opts: { machine: string; cwd: string },
  ): Promise<{ agent_id: string }>;
  wait(id: string, timeoutMs: number): Promise<{ timed_out: boolean; agents: SubAgentSnapshot[] }>;
  /** Stop the session's sub-agents (the remote fix among them). */
  interrupt(): Promise<void>;
  /** Today's path: the fix in this session. */
  local(text: string, label: string): Promise<FixAllPromptResult>;
  log: Log;
  waitMs?: number;
}

export interface FleetFix {
  /** A new fix group starts (a fresh conversation). */
  reset(): void;
  prompt(
    text: string,
    label: string,
    onWhere?: (node: string) => void,
  ): Promise<FixAllPromptResult>;
  /** Stop the fix on its node, if one runs. */
  abort(): void;
}

/** A retry on a fresh agent: it needs what was asked first, since it never saw that turn. */
export function retryWithContext(first: string, retry: string): string {
  return `${first}\n\nAn earlier attempt already changed files in this folder for the above (see \`git diff\`): build on it.\n\n${retry}`;
}

export function createFleetFix(deps: FleetFixDeps): FleetFix {
  /** The group's first ask, and whether it ran on a node (this session never saw it then). */
  let first: { text: string; remote: boolean } | null = null;
  let aborting: (() => void) | null = null;
  let seq = 0;

  async function onNode(
    node: string,
    root: string,
    text: string,
    label: string,
    onWhere?: (node: string) => void,
  ): Promise<FixAllPromptResult | "local"> {
    let stopped = false;
    const stop = new Promise<"stopped">((resolve) => {
      aborting = () => {
        stopped = true;
        resolve("stopped");
      };
    });
    try {
      let id: string;
      try {
        const name = `Fix ${++seq}: ${label}`.slice(0, 80);
        id = (await deps.spawn(name, text, { machine: node, cwd: root })).agent_id;
      } catch (error) {
        deps.log("WARN", "Fix couldn't start on the fleet node; fixing here", {
          node,
          error: error instanceof Error ? error.message : String(error),
        });
        return stopped ? { reply: "", error: "Stopped.", planSubmitted: false } : "local";
      }
      deps.log("INFO", "Fix running on a fleet node", { node, agent: id });
      onWhere?.(node);
      if (stopped) await deps.interrupt().catch(() => {});
      const waitMs = deps.waitMs ?? FLEET_FIX_WAIT_MS;
      const got = await Promise.race([deps.wait(id, waitMs), stop]);
      if (got === "stopped") {
        await deps.interrupt().catch(() => {});
        return { reply: "", error: "Stopped.", planSubmitted: false };
      }
      const snap = got.agents.find((a) => a.agent_id === id);
      if (got.timed_out || !snap) {
        await deps.interrupt().catch(() => {});
        return {
          reply: "",
          error: `The fix on ${node} took longer than ${Math.round(waitMs / 60_000)} minutes.`,
          planSubmitted: false,
        };
      }
      if (snap.state === "completed") {
        return { reply: snap.output ?? "", error: null, planSubmitted: false };
      }
      // It never got going there (the node went away or refused): fix here instead.
      if (snap.state === "failed" && snap.turn_count === 0 && !stopped) {
        deps.log("WARN", "Fix failed to start on the fleet node; fixing here", {
          node,
          error: snap.error ?? "",
        });
        return "local";
      }
      return {
        reply: snap.output ?? "",
        error: stopped
          ? "Stopped."
          : (snap.error ?? `The agent on ${node} stopped (${snap.state}).`),
        planSubmitted: false,
      };
    } finally {
      aborting = null;
    }
  }

  return {
    reset() {
      first = null;
    },
    async prompt(text, label, onWhere) {
      const retry = first !== null;
      const firstRemote = first?.remote ?? false;
      const remoteText = first ? retryWithContext(first.text, text) : text;
      const root = await deps.root().catch(() => null);
      const node = root ? await deps.pickNode(root).catch(() => undefined) : undefined;
      if (node && root) {
        const r = await onNode(node, root, remoteText, label, onWhere);
        if (r !== "local") {
          if (!retry) first = { text, remote: true };
          return r;
        }
      }
      if (!retry) first = { text, remote: false };
      return deps.local(firstRemote ? remoteText : text, label);
    },
    abort() {
      aborting?.();
    },
  };
}

// ── Checks on a node ───────────────────────────────────────────────────

/** The part of FleetService the checks use. */
export interface FleetJobs {
  run(
    cwd: string,
    name: string,
    opts: { node: string; includeUncommitted: true; spec: FleetJobSpec },
  ): Promise<{ job: FleetJob }>;
  get(id: string): Promise<FleetJob | undefined>;
  cancel(id: string): Promise<unknown>;
  /** Log text from `offset` bytes. */
  logs(id: string, opts: { offset: number }): Promise<string>;
}

export interface FleetChecksDeps {
  pickNode(root: string): Promise<string | undefined>;
  fleet: FleetJobs;
  /** A fresh clone has nothing installed: these run first (resolveSetupSteps). */
  setup(root: string, commands: readonly FixCheck[]): Promise<FixCheck[]>;
  /** A folder's build, run once when its check fails there and the check re-run (resolveBuildStep). */
  build(root: string, dir?: string): FixCheck | null;
  /** Today's path: the checks in this folder. */
  local(
    root: string,
    commands: readonly FixCheck[],
    signal: AbortSignal,
    onCommand?: (index: number, command: FixCheck) => void,
  ): Promise<CheckResult>;
  log: Log;
  pollMs?: number;
}

const MARK = "@@EZFIX";
const MARK_RE = /^@@EZFIX (setup|check|build|recheck) (\d+) (start|end)(?: (-?\d+))?\s*$/;

const shq = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * One bash script for the node: setup steps (a failure there is the fleet's problem, exit 90),
 * then each check in order, stopping at the first failure. A check that fails gets its folder's
 * build once and runs again, as the run's own folder had at its start. Markers delimit each part.
 */
export function fleetCheckScript(
  setup: readonly FixCheck[],
  commands: readonly FixCheck[],
  builds: readonly (FixCheck | null)[],
): string {
  const step = (kind: string, i: number, c: FixCheck): string[] => [
    `echo '${MARK} ${kind} ${i} start'`,
    "(",
    ...(c.dir ? [`cd -- ${shq(c.dir)} || exit 97`] : []),
    c.command,
    "); c=$?",
    `printf '\\n${MARK} ${kind} ${i} end %s\\n' "$c"`,
  ];
  const lines = ["set +e", 'R="$(pwd)"'];
  setup.forEach((s, i) => {
    lines.push('cd "$R"', ...step("setup", i, s), '[ "$c" -eq 0 ] || exit 90');
  });
  commands.forEach((c, i) => {
    lines.push('cd "$R"', ...step("check", i, c));
    const b = builds[i];
    if (b) {
      lines.push('if [ "$c" -ne 0 ]; then', 'cd "$R"', ...step("build", i, b));
      lines.push('if [ "$c" -eq 0 ]; then', 'cd "$R"', ...step("recheck", i, c), "else c=1; fi");
      lines.push("fi");
    }
    lines.push('[ "$c" -eq 0 ] || exit 1');
  });
  return `${lines.join("\n")}\n`;
}

interface Part {
  kind: string;
  index: number;
  code: number | null;
  output: string;
}

/** The marked parts of the job's log, in order; `code` null while one hasn't ended. */
export function parseFleetCheckLog(log: string): Part[] {
  const parts: Part[] = [];
  let open: { part: Part; lines: string[] } | null = null;
  for (const line of log.split("\n")) {
    const m = MARK_RE.exec(line);
    if (!m) {
      open?.lines.push(line);
      continue;
    }
    const [, kind = "", index = "0", edge, code] = m;
    if (edge === "start") {
      open = { part: { kind, index: Number(index), code: null, output: "" }, lines: [] };
      parts.push(open.part);
    } else if (open && open.part.kind === kind && open.part.index === Number(index)) {
      open.part.code = Number(code ?? 1);
      open.part.output = open.lines.join("\n");
      open = null;
    }
  }
  if (open) open.part.output = open.lines.join("\n");
  return parts;
}

class FleetInfraError extends Error {}

const sleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    const t = setTimeout(done, ms);
    function done(): void {
      clearTimeout(t);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });

/**
 * The checks after a fix: on a fleet node when one can take them, as one job at this folder's HEAD
 * plus its uncommitted changes (the fix); else, or when the fleet fails them (not a check), here.
 */
export async function runFixChecksOnFleet(
  deps: FleetChecksDeps,
  root: string,
  commands: readonly FixCheck[],
  signal: AbortSignal,
  onCommand?: (index: number, command: FixCheck, where?: string) => void,
): Promise<CheckResult> {
  const local = (): Promise<CheckResult> => deps.local(root, commands, signal, onCommand);
  if (commands.length === 0 || signal.aborted) return local();
  const node = await deps.pickNode(root).catch(() => undefined);
  if (!node) return local();
  try {
    return await onNode(deps, node, root, commands, signal, onCommand);
  } catch (error) {
    if (signal.aborted) {
      const command = commands[0] ? checkLabel(commands[0]) : "";
      return { ok: false, command, tail: "", timedOut: false, aborted: true };
    }
    deps.log("WARN", "Checks failed on the fleet node, not in a check; running them here", {
      node,
      error: error instanceof Error ? error.message : String(error),
    });
    return local();
  }
}

async function onNode(
  deps: FleetChecksDeps,
  node: string,
  root: string,
  commands: readonly FixCheck[],
  signal: AbortSignal,
  onCommand?: (index: number, command: FixCheck, where?: string) => void,
): Promise<CheckResult> {
  const setup = await deps.setup(root, commands);
  const builds = commands.map((c) => deps.build(root, c.dir));
  const perCheck = CHECK_TIMEOUT_MS / 60_000;
  const spec: FleetJobSpec = {
    name: "fix-checks",
    kind: "custom",
    command: fleetCheckScript(setup, commands, builds),
    env: { CI: "1", FORCE_COLOR: "0", NO_COLOR: "1" },
    timeoutMinutes: perCheck * (setup.length + commands.length + builds.filter(Boolean).length * 2),
  };
  let job: FleetJob;
  try {
    job = (await deps.fleet.run(root, "fix-checks", { node, includeUncommitted: true, spec })).job;
  } catch (error) {
    throw new FleetInfraError(error instanceof Error ? error.message : String(error));
  }
  deps.log("INFO", "Checks running on a fleet node", { node, job: job.id });
  let log = "";
  let offset = 0;
  let told = -1;
  const pull = async (): Promise<void> => {
    const text = await deps.fleet.logs(job.id, { offset });
    offset += Buffer.byteLength(text);
    log += text;
    for (const p of parseFleetCheckLog(log)) {
      if (p.kind !== "check" || p.index <= told) continue;
      told = p.index;
      const c = commands[p.index];
      if (c) onCommand?.(p.index, c, node);
    }
  };
  const aborted = (): CheckResult => {
    const current = commands[Math.max(0, told)];
    return {
      ok: false,
      command: current ? checkLabel(current) : "",
      tail: "",
      timedOut: false,
      aborted: true,
    };
  };
  const pollMs = deps.pollMs ?? 3000;
  for (;;) {
    if (signal.aborted) {
      await deps.fleet.cancel(job.id).catch(() => {});
      return aborted();
    }
    const now = await deps.fleet.get(job.id);
    if (!now) throw new FleetInfraError("the job is gone");
    const dispatched = !!now.node && !!now.remoteId && now.state !== "queued";
    if (dispatched) await pull().catch(() => {});
    if (now.state === "passed") {
      return { ok: true };
    }
    if (now.state === "failed") {
      if (!dispatched) throw new FleetInfraError(now.summary ?? "failed before it ran");
      await pull().catch(() => {});
      const parts = parseFleetCheckLog(log);
      // The last run of each check (the re-run after a build, when there was one).
      const last = new Map<number, Part>();
      for (const p of parts) if (p.kind === "check" || p.kind === "recheck") last.set(p.index, p);
      for (const [index, p] of [...last].sort((a, b) => a[0] - b[0])) {
        const c = commands[index];
        if (!c) continue;
        const build = parts.find((x) => x.kind === "build" && x.index === index);
        if (p.code !== null && p.code !== 0) {
          const out = build && build.code !== 0 ? `${p.output}\n${build.output}` : p.output;
          return {
            ok: false,
            command: checkLabel(c),
            tail: outputTail(out),
            timedOut: false,
            aborted: false,
          };
        }
        if (p.code === null && /timed out/i.test(now.summary ?? "")) {
          const note = `\n(stopped after ${Math.round(spec.timeoutMinutes)} min on ${node})`;
          return {
            ok: false,
            command: checkLabel(c),
            tail: outputTail(p.output + note),
            timedOut: true,
            aborted: false,
          };
        }
      }
      throw new FleetInfraError(now.summary ?? "failed outside the checks");
    }
    if (now.state === "error" || now.state === "cancelled") {
      if (signal.aborted) return aborted();
      throw new FleetInfraError(now.summary ?? now.state);
    }
    await sleep(pollMs, signal);
  }
}
