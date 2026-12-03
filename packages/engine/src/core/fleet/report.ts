// `ezcoder fleet report`: what ran where, how busy each machine was, how long
// work waited for a free slot, what machine failures cost, and plain advice
// drawn from those numbers (never guesses). Reads only local history: fleet
// jobs (~/.ezcoder/fleet/jobs.json), validation stages
// (~/.ezcoder/validation/jobs.json), learned profiles, and live node info.
import type { ValidationJob } from "../validation/types.js";
import type { NodeView } from "./fleet-scheduler.js";
import { expectedOf, formatExpected, type WorkProfile } from "./profiles.js";
import type { FleetJob } from "./types.js";

export const THIS_COMPUTER = "this computer";

/** One finished or running piece of work, from either history. */
export interface RunRecord {
  kind: "job" | "stage";
  name: string;
  machine?: string;
  state: string;
  createdAt: string;
  dispatchedAt?: string;
  startedAt?: string;
  finishedAt?: string;
  /** Machines the work was lost on and moved away from. */
  lostOn: string[];
  peakMemoryGb?: number;
}

export interface MachineStats {
  name: string;
  slots?: number;
  online?: boolean;
  /** Under memory/CPU pressure right now (self-tuning slots). */
  pressure?: string;
  runs: number;
  passed: number;
  failed: number;
  /** Seconds spent running work. */
  busySeconds: number;
  /** busy / (slots x active span), 0..1; undefined without slots. */
  utilization?: number;
  /** Times work was lost on this machine and moved elsewhere. */
  lost: number;
  peakMemoryGb?: number;
}

export interface FleetReport {
  since: string;
  until: string;
  /** From the first work created to the last finished (the span work existed). */
  activeSeconds: number;
  runs: number;
  passed: number;
  failed: number;
  /** Seconds from queued to dispatched (median, 90th percentile, max). */
  wait: { median: number; p90: number; max: number; samples: number };
  recovered: number;
  /** Lost work that still ended in error. */
  unrecovered: number;
  machines: MachineStats[];
  /** Longest kinds of work by learned median time. */
  slowest: Array<{ key: string; seconds: number; memoryGb?: number; runs: number }>;
  advice: string[];
}

const secs = (a?: string, b?: string) => {
  if (!a || !b) return undefined;
  const s = (Date.parse(b) - Date.parse(a)) / 1000;
  return Number.isFinite(s) && s >= 0 ? s : undefined;
};

function pct(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]!;
}

export function fromFleetJob(j: FleetJob): RunRecord {
  return {
    kind: "job",
    name: j.name,
    ...(j.node && { machine: j.node }),
    state: j.state,
    createdAt: j.createdAt,
    ...(j.dispatchedAt && { dispatchedAt: j.dispatchedAt }),
    ...(j.startedAt && { startedAt: j.startedAt }),
    ...(j.finishedAt && { finishedAt: j.finishedAt }),
    lostOn: (j.requeues ?? []).map((r) => r.from),
    ...(j.peakMemoryGb && { peakMemoryGb: j.peakMemoryGb }),
  };
}

export function fromValidationJob(j: ValidationJob): RunRecord {
  const machine =
    j.backend === "local"
      ? THIS_COMPUTER
      : j.machine && j.machine !== j.backend
        ? j.machine
        : j.backend;
  return {
    kind: "stage",
    name: j.stage,
    ...(machine && { machine }),
    state: j.state,
    createdAt: j.createdAt,
    ...(j.dispatchedAt && { dispatchedAt: j.dispatchedAt }),
    ...(j.startedAt && { startedAt: j.startedAt }),
    ...(j.finishedAt && { finishedAt: j.finishedAt }),
    lostOn: (j.requeues ?? []).map((r) => r.from.split("/").pop() ?? r.from),
    ...(j.peakMemoryGb && { peakMemoryGb: j.peakMemoryGb }),
  };
}

export interface ReportInput {
  runs: RunRecord[];
  nodes: NodeView[];
  /** Slots of this computer's local validation stages. */
  localSlots?: number;
  profiles?: Record<string, WorkProfile>;
  sinceMs: number;
  now?: number;
}

export function buildFleetReport(input: ReportInput): FleetReport {
  const now = input.now ?? Date.now();
  const since = now - input.sinceMs;
  const runs = input.runs.filter((r) => Date.parse(r.finishedAt ?? r.createdAt) >= since);
  const finished = runs.filter((r) => r.finishedAt);
  const passed = runs.filter((r) => r.state === "passed").length;
  const failed = runs.filter((r) => r.state === "failed").length;
  const waits = runs
    .map((r) => secs(r.createdAt, r.dispatchedAt))
    .filter((s): s is number => s !== undefined)
    .sort((a, b) => a - b);
  // Time any work existed (queued to finished), gaps between batches left out.
  const spans = runs
    .map((r) => [Date.parse(r.createdAt), Date.parse(r.finishedAt ?? new Date(now).toISOString())])
    .filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b) && b! >= a!)
    .sort((x, y) => x[0]! - y[0]!) as Array<[number, number]>;
  let activeMs = 0;
  let cur: [number, number] | undefined;
  for (const [a, b] of spans) {
    if (cur && a <= cur[1]) cur[1] = Math.max(cur[1], b);
    else {
      if (cur) activeMs += cur[1] - cur[0];
      cur = [a, b];
    }
  }
  if (cur) activeMs += cur[1] - cur[0];
  const activeSeconds = runs.length ? Math.max(1, activeMs / 1000) : 0;

  const byName = new Map<string, MachineStats>();
  const machine = (name: string): MachineStats => {
    let m = byName.get(name);
    if (!m)
      byName.set(name, (m = { name, runs: 0, passed: 0, failed: 0, busySeconds: 0, lost: 0 }));
    return m;
  };
  for (const n of input.nodes) {
    const m = machine(n.name);
    if (n.info) m.slots = n.info.slots;
    m.online = n.online && !n.incompatible;
    if (n.info?.pressure) m.pressure = n.info.pressure;
  }
  if (input.localSlots) machine(THIS_COMPUTER).slots = input.localSlots;
  for (const r of runs) {
    for (const from of r.lostOn) machine(from).lost++;
    if (!r.machine) continue;
    const m = machine(r.machine);
    if (r.finishedAt || r.startedAt) m.runs++;
    if (r.state === "passed") m.passed++;
    if (r.state === "failed") m.failed++;
    const s = secs(
      r.startedAt ?? r.dispatchedAt,
      r.finishedAt ?? (r.startedAt ? new Date(now).toISOString() : undefined),
    );
    if (s !== undefined) m.busySeconds += s;
    if (r.peakMemoryGb && r.peakMemoryGb > (m.peakMemoryGb ?? 0)) m.peakMemoryGb = r.peakMemoryGb;
  }
  for (const m of byName.values()) {
    if (m.slots && activeSeconds > 0) {
      m.utilization = Math.min(1, m.busySeconds / (m.slots * activeSeconds));
    }
  }
  const machines = [...byName.values()]
    .filter((m) => m.name !== THIS_COMPUTER || m.runs > 0)
    .sort((a, b) => b.busySeconds - a.busySeconds);
  const lostRuns = runs.filter((r) => r.lostOn.length);
  const recovered = lostRuns.filter((r) => r.state === "passed" || r.state === "failed").length;
  const unrecovered = lostRuns.filter((r) => r.state === "error").length;

  const slowest = Object.entries(input.profiles ?? {})
    .map(([key, p]) => ({ key, e: expectedOf(p) }))
    .filter((x): x is { key: string; e: NonNullable<ReturnType<typeof expectedOf>> } => !!x.e)
    .sort((a, b) => b.e.seconds - a.e.seconds)
    .slice(0, 5)
    .map(({ key, e }) => ({
      key,
      seconds: e.seconds,
      runs: e.runs,
      ...(e.memoryGb && { memoryGb: e.memoryGb }),
    }));

  const report: FleetReport = {
    since: new Date(since).toISOString(),
    until: new Date(now).toISOString(),
    activeSeconds: Math.round(activeSeconds),
    runs: runs.length,
    passed,
    failed,
    wait: {
      median: Math.round(pct(waits, 0.5)),
      p90: Math.round(pct(waits, 0.9)),
      max: Math.round(waits.at(-1) ?? 0),
      samples: waits.length,
    },
    recovered,
    unrecovered,
    machines,
    slowest,
    advice: [],
  };
  report.advice = adviseFrom(report, input.nodes, finished.length);
  return report;
}

/** Plain advice from the measured numbers only. */
export function adviseFrom(r: FleetReport, nodes: readonly NodeView[], finished: number): string[] {
  const out: string[] = [];
  if (!nodes.length) {
    out.push(
      "No other machines are paired, so all work runs on this computer. Pair one with `ezcoder node init` there and `ezcoder fleet add` here.",
    );
  }
  const remote = r.machines.filter((m) => m.name !== THIS_COMPUTER && m.slots);
  const busy = remote.filter((m) => (m.utilization ?? 0) >= 0.7);
  if (r.wait.samples >= 5 && r.wait.p90 >= 60 && remote.length && busy.length === remote.length) {
    out.push(
      `Work often waited for a free slot (1 in 10 waited ${formatExpected(r.wait.p90).slice(1)} or more) while every machine was at least 70% busy. Another machine, or more slots on one with spare CPU and memory (\`ezcoder node config --slots N\` there), would cut the wait.`,
    );
  }
  const idle = remote.filter((m) => m.online && (m.utilization ?? 0) < 0.1 && m.runs < 2);
  if (finished >= 10 && idle.length && busy.length) {
    out.push(
      `${idle.map((m) => m.name).join(", ")} took almost no work while ${busy.map((m) => m.name).join(", ")} stayed busy: check its labels, docker and model logins (\`ezcoder fleet nodes\`), since work that needs them can't go there.`,
    );
  }
  for (const m of r.machines.filter((x) => x.lost > 0)) {
    out.push(
      `${m.name} dropped work ${m.lost} time${m.lost === 1 ? "" : "s"} (it went offline or restarted mid-run; the work moved elsewhere). Check its power, sleep settings and network.`,
    );
  }
  if (r.unrecovered) {
    out.push(
      `${r.unrecovered} piece${r.unrecovered === 1 ? "" : "s"} of lost work could not be moved (deploys and custom jobs without "retry": true are never re-run on their own). Re-run ${r.unrecovered === 1 ? "it" : "them"} yourself.`,
    );
  }
  for (const m of r.machines.filter((x) => x.pressure)) {
    out.push(`${m.name} is taking no new work right now: ${m.pressure}.`);
  }
  const biggest = Math.max(0, ...nodes.map((n) => n.info?.memoryGb ?? 0));
  for (const s of r.slowest) {
    if (s.memoryGb && biggest && s.memoryGb > biggest * 0.8) {
      out.push(
        `${readableKey(s.key)} peaks at ${s.memoryGb} GB, close to the biggest machine's ${Math.round(biggest)} GB; a machine with more memory would let it run beside other work.`,
      );
    }
  }
  if (!out.length) {
    out.push(
      r.runs
        ? "No bottleneck found: the machines kept up with the work."
        : "No work in this period yet.",
    );
  }
  return out;
}

const dur = (s: number) =>
  s < 90
    ? `${Math.round(s)} s`
    : s < 5400
      ? `${Math.round(s / 60)} min`
      : `${(s / 3600).toFixed(1)} h`;

export function formatFleetReport(r: FleetReport): string {
  const lines: string[] = [];
  lines.push(
    `Fleet report, ${r.since.slice(0, 16).replace("T", " ")} to ${r.until.slice(0, 16).replace("T", " ")} UTC`,
  );
  lines.push(
    `Work: ${r.runs} (${r.passed} passed, ${r.failed} failed), active for ${dur(r.activeSeconds)}`,
  );
  if (r.wait.samples) {
    lines.push(
      `Wait for a free slot: median ${dur(r.wait.median)}, 1 in 10 over ${dur(r.wait.p90)}, longest ${dur(r.wait.max)}`,
    );
  }
  if (r.recovered || r.unrecovered) {
    lines.push(
      `Machine failures: ${r.recovered} recovered on another machine, ${r.unrecovered} not`,
    );
  }
  if (r.machines.length) {
    lines.push("", "Machines:");
    for (const m of r.machines) {
      const parts = [
        `${m.runs} run${m.runs === 1 ? "" : "s"}`,
        `busy ${dur(m.busySeconds)}`,
        ...(m.utilization !== undefined
          ? [`${Math.round(m.utilization * 100)}% of ${m.slots} slots`]
          : []),
        ...(m.lost ? [`dropped ${m.lost}`] : []),
        ...(m.peakMemoryGb ? [`peak ${m.peakMemoryGb} GB`] : []),
        ...(m.online === false ? ["offline now"] : []),
        ...(m.pressure ? [`no new work now: ${m.pressure}`] : []),
      ];
      lines.push(`  ${m.name}: ${parts.join(", ")}`);
    }
  }
  if (r.slowest.length) {
    lines.push("", "Longest work (learned):");
    for (const s of r.slowest) {
      lines.push(
        `  ${readableKey(s.key)}: usually ${formatExpected(s.seconds).slice(1)}${s.memoryGb ? `, up to ${s.memoryGb} GB` : ""} (${s.runs} run${s.runs === 1 ? "" : "s"})`,
      );
    }
  }
  lines.push("", "Advice:");
  for (const a of r.advice) lines.push(`  - ${a}`);
  return lines.join("\n");
}

/** "24h", "7d", "90m" -> ms. */
export function parseSince(text: string | undefined): number {
  if (!text) return 86_400_000;
  const m = /^(\d+(?:\.\d+)?)\s*(m|h|d)$/i.exec(text.trim());
  if (!m) throw new Error(`--since must look like 90m, 24h or 7d (got "${text}")`);
  const n = Number(m[1]);
  return n * { m: 60_000, h: 3_600_000, d: 86_400_000 }[m[2]!.toLowerCase() as "m" | "h" | "d"];
}

/** "owner/repo|job:test" -> "test (owner/repo)"; stages and commands likewise. */
export function readableKey(key: string): string {
  const [project, what] = [key.slice(0, key.lastIndexOf("|")), key.slice(key.lastIndexOf("|") + 1)];
  const m = /^(job|stage|cmd):(.*)$/.exec(what);
  if (!m) return key;
  const name = m[1] === "stage" ? `stage ${m[2]}` : m[1] === "cmd" ? "a one-off command" : m[2];
  return `${name} (${project.split("/").slice(-2).join("/")})`;
}
