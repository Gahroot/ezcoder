import type { SubAgentSnapshot } from "@prestyj/engine/internal/core/subagent-manager.js";
import {
  agentNodeProblem,
  freeAgentSlots,
  playGateNodeProblem,
  probeNode,
  readFleetNodes,
  type FleetNodeEntry,
  type ProbedNode,
} from "@prestyj/engine/internal/core/fleet/remote-agent-nodes.js";
import { remoteSourceReady } from "@prestyj/engine/internal/core/fleet/remote-agent.js";
import type { NodeInfo } from "@prestyj/engine/internal/core/fleet/protocol.js";

/**
 * Play on the Fleet: a job's coder runs on a paired machine when one can take it
 * now, else on this computer as before.
 *
 * A usable machine is online, signed in to the coder's model provider, has a free
 * agent slot and no memory/CPU pressure, and runs an EZ Coder that enforces Play's
 * child gate (risky steps refused there: a remote coder can't ask the operator).
 * The job's repository needs an origin remote with some history pushed (the node
 * rebuilds it from origin plus a patch).
 *
 * The coder is a remote child of the job's own session (same model, the session's
 * gate marker in its env); its edits sync back into the job's worktree. If it never
 * got going there (the machine went away or refused), the job runs here instead.
 */

/** Each wait for the remote coder; the scheduler's wall time stops it for real. */
export const PLAY_REMOTE_WAIT_SLICE_MS = 10 * 60_000;

const TERMINAL = new Set(["completed", "failed", "interrupted", "closed", "reaped"]);

export interface PlayNodeOptions {
  /** The coder's model provider: machines not signed in to it are skipped. */
  provider?: string;
  nodesFile?: string;
  probe?: (node: FleetNodeEntry) => Promise<NodeInfo | undefined>;
}

export interface PlayFleetView {
  /** Machines that can take a Play coder now, best first. */
  usable: ProbedNode[];
  /** Paired machines that can't, and why. */
  skipped: Array<{ name: string; reason: string }>;
}

/** Probe the paired machines for Play work. */
export async function probePlayNodes(options: PlayNodeOptions = {}): Promise<PlayFleetView> {
  const nodes = await readFleetNodes(options.nodesFile).catch(() => []);
  const probe = options.probe ?? ((node: FleetNodeEntry) => probeNode(node));
  const probed = await Promise.all(nodes.map(async (node) => ({ node, info: await probe(node) })));
  const usable: ProbedNode[] = [];
  const skipped: PlayFleetView["skipped"] = [];
  for (const p of probed) {
    const reason =
      (p.info ? playGateNodeProblem(p.node.name, p.info) : undefined) ??
      agentNodeProblem(p, options.provider);
    if (reason) skipped.push({ name: p.node.name, reason });
    else usable.push(p);
  }
  usable.sort(
    (a, b) =>
      freeAgentSlots(b) - freeAgentSlots(a) ||
      (a.info?.load ?? 0) - (b.info?.load ?? 0) ||
      a.node.name.localeCompare(b.node.name),
  );
  return { usable, skipped };
}

/** Free agent slots on the machines that could take Play coders (signed in to `provider`, when given). */
export async function playFleetFreeSlots(options: PlayNodeOptions = {}): Promise<number> {
  const { usable } = await probePlayNodes(options);
  return usable.reduce((sum, p) => sum + Math.max(0, freeAgentSlots(p)), 0);
}

export interface PlayNodePick {
  /** The machine to run on, or undefined: run here. */
  node?: string;
  /** Why it runs where it does (logged; told to the captain when it stays here). */
  reason: string;
}

/** The machine a job in `cwd` should run on, or why it stays on this computer. */
export async function pickPlayNode(
  cwd: string,
  options: PlayNodeOptions & { sourceReady?: (cwd: string) => Promise<boolean> } = {},
): Promise<PlayNodePick> {
  const nodes = await readFleetNodes(options.nodesFile).catch(() => []);
  if (nodes.length === 0) return { reason: "no Fleet machines are paired" };
  if (!(await (options.sourceReady ?? remoteSourceReady)(cwd))) {
    return {
      reason:
        "the repository has no origin remote with pushed history, so other machines can't rebuild it",
    };
  }
  const view = await probePlayNodes(options);
  const best = view.usable[0];
  if (best) return { node: best.node.name, reason: `${best.node.name} has a free slot` };
  return {
    reason: `no Fleet machine can take it now (${view.skipped.map((s) => `${s.name}: ${s.reason}`).join("; ")})`,
  };
}

/** The job session's sub-agent controls the remote coder runs through. */
export interface PlayRemoteSession {
  spawn(
    label: string,
    task: string,
    options: { machine: string; cwd: string },
  ): Promise<{ agent_id: string }>;
  wait(id: string, timeoutMs: number): Promise<{ timed_out: boolean; agents: SubAgentSnapshot[] }>;
  /** Stop the session's sub-agents (the remote coder among them). */
  interrupt(): Promise<void>;
}

export interface PlayCoderResult {
  ok: boolean;
  error?: string;
  answer?: string;
  /** The Fleet machine it ran on; absent = this computer. */
  machine?: string;
  /** Why it ran here after a machine was picked (the start failed there). */
  fellBack?: string;
}

export interface PlacedCoderInput {
  session: PlayRemoteSession;
  /** The job's worktree. */
  cwd: string;
  label: string;
  /** The machine to try first (pickPlayNode), or undefined: run here. */
  node: string | undefined;
  /** The job's prompt for a coder on `machine`. */
  remotePrompt: (machine: string) => string;
  /** Today's path: the coder in this session, here. */
  runLocal: () => Promise<{ ok: boolean; error?: string; answer?: string }>;
  /** Stop the local run. */
  abortLocal: () => void;
  /** Where it runs: a machine name, or null for this computer. */
  onPlaced?: (machine: string | null) => void;
  log?: (message: string, data?: Record<string, unknown>) => void;
  waitSliceMs?: number;
}

export interface PlacedCoder {
  done: Promise<PlayCoderResult>;
  abort: (reason: string) => void;
}

const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** Run a Play coder on `node` when given, falling back here when it never started there. */
export function runPlacedCoder(input: PlacedCoderInput): PlacedCoder {
  let aborted: string | null = null;
  let remoteLive = false;
  let localLive = false;
  const log = input.log ?? (() => {});

  const remote = async (
    node: string,
  ): Promise<PlayCoderResult | { notStarted: string } | { stopped: string }> => {
    let id: string;
    try {
      id = (
        await input.session.spawn(input.label, input.remotePrompt(node), {
          machine: node,
          cwd: input.cwd,
        })
      ).agent_id;
    } catch (error) {
      return aborted ? { stopped: aborted } : { notStarted: message(error) };
    }
    remoteLive = true;
    input.onPlaced?.(node);
    log("Play job running on a Fleet machine", { node, agent: id });
    if (aborted) await input.session.interrupt().catch(() => {});
    let snapshot: SubAgentSnapshot | undefined;
    try {
      for (;;) {
        const got = await input.session.wait(id, input.waitSliceMs ?? PLAY_REMOTE_WAIT_SLICE_MS);
        snapshot = got.agents.find((a) => a.agent_id === id) ?? snapshot;
        if (!snapshot) return { ok: false, error: `The coder on ${node} is gone.`, machine: node };
        if (TERMINAL.has(snapshot.state)) break;
        if (aborted) await input.session.interrupt().catch(() => {});
      }
    } finally {
      remoteLive = false;
    }
    if (aborted) return { ok: false, error: aborted, answer: snapshot.output ?? "", machine: node };
    if (snapshot.state === "completed") {
      return { ok: true, answer: snapshot.output ?? "", machine: node };
    }
    // It never got going there (the machine went away, refused, or was too old): run here.
    if (snapshot.state === "failed" && snapshot.turn_count === 0) {
      return { notStarted: snapshot.error ?? `the coder on ${node} failed before its first turn` };
    }
    return {
      ok: false,
      error: snapshot.error ?? `The coder on ${node} stopped (${snapshot.state}).`,
      answer: snapshot.output ?? "",
      machine: node,
    };
  };

  const done = (async (): Promise<PlayCoderResult> => {
    let fellBack: string | undefined;
    if (input.node && !aborted) {
      const r = await remote(input.node);
      if ("stopped" in r) return { ok: false, error: r.stopped };
      if (!("notStarted" in r)) return r;
      fellBack = `${input.node} couldn't start it (${r.notStarted})`;
      log("Play job couldn't start on its Fleet machine; running it here", {
        node: input.node,
        error: r.notStarted,
      });
    }
    if (aborted) return { ok: false, error: aborted };
    input.onPlaced?.(null);
    localLive = true;
    try {
      const r = await input.runLocal();
      return { ...r, ...(fellBack && { fellBack }) };
    } finally {
      localLive = false;
    }
  })();

  return {
    done,
    abort(reason) {
      if (aborted) return;
      aborted = reason;
      if (remoteLive) void input.session.interrupt().catch(() => {});
      if (localLive) input.abortLocal();
    },
  };
}

/** The fenced block a remote coder ends its answer with (its report_evidence arguments). */
export const PLAY_EVIDENCE_FENCE = "play-evidence";
/** Where a remote coder saves artifact files (they sync back; removed before the commit). */
export const PLAY_EVIDENCE_DIR = ".play-evidence";

/** The last ```play-evidence JSON block of a remote coder's answer, or null. */
export function parsePlayEvidence(answer: string | undefined): unknown {
  if (!answer) return null;
  const re = new RegExp("```" + PLAY_EVIDENCE_FENCE + "[^\\n]*\\n([\\s\\S]*?)\\n?```", "g");
  let last: string | null = null;
  for (const m of answer.matchAll(re)) last = m[1] ?? null;
  if (last === null) return null;
  try {
    return JSON.parse(last) as unknown;
  } catch {
    return null;
  }
}
