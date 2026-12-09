// Node lookup for remote sub-agents (spawn_agent `machine`). Read-only view of
// the controller's paired nodes in ~/.ezcoder/fleet/nodes.json — the fleet
// registry owns that file and writes it; this module only reads it, so remote
// agents don't depend on the registry's internals.
import fs from "node:fs/promises";
import path from "node:path";
import { ANTIGRAVITY_AUTH_KEY, getAppPaths } from "@prestyj/core";
import { compareVersions, controllerVersion, pinnedFetch, PinnedTlsAgent } from "./client.js";
import { FLEET_PROTOCOL, PROTOCOL_HEADER, VERSION_HEADER, type NodeInfo } from "./protocol.js";

export interface FleetNodeEntry {
  name: string;
  /** Base URL, e.g. http://my-pc.tailnet.ts.net:7377 */
  url: string;
  token: string;
  labels?: string[];
  /** Pinned SHA-256 of an https node's TLS certificate (X10). */
  fingerprint?: string;
  /**
   * Logins this controller shared here (share-auth), whose leases it renews.
   * `true` (written before per-provider sharing) means every shareable login.
   */
  sharedAuth?: boolean | string[];
}

export function fleetNodesFile(): string {
  return path.join(getAppPaths().agentDir, "fleet", "nodes.json");
}

/** Paired nodes; [] when the file is missing or unreadable. */
export async function readFleetNodes(file = fleetNodesFile()): Promise<FleetNodeEntry[]> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await fs.readFile(file, "utf-8"));
  } catch {
    return [];
  }
  const nodes = (parsed as { nodes?: unknown })?.nodes;
  if (!Array.isArray(nodes)) return [];
  return nodes
    .filter(
      (node): node is FleetNodeEntry =>
        !!node &&
        typeof node.name === "string" &&
        typeof node.url === "string" &&
        typeof node.token === "string",
    )
    .map((node) => ({
      ...node,
      ...(typeof node.fingerprint === "string" ? { fingerprint: node.fingerprint } : {}),
    }));
}

/**
 * Auth plus the S3 protocol/version headers. Protocol-2 nodes refuse requests
 * without them (426), so every direct call to a node must send these.
 */
export function nodeHeaders(node: FleetNodeEntry): Record<string, string> {
  return {
    authorization: `Bearer ${node.token}`,
    [PROTOCOL_HEADER]: String(FLEET_PROTOCOL),
    [VERSION_HEADER]: controllerVersion(),
  };
}

const pinnedAgents = new Map<string, PinnedTlsAgent>();

/** TLS agent that pins the node's certificate (https nodes paired with a fingerprint). */
export function nodeTlsAgent(node: FleetNodeEntry): PinnedTlsAgent | undefined {
  if (!node.fingerprint || !/^https:/i.test(node.url)) return undefined;
  let agent = pinnedAgents.get(node.fingerprint);
  if (!agent) {
    agent = new PinnedTlsAgent(node.fingerprint);
    pinnedAgents.set(node.fingerprint, agent);
  }
  return agent;
}

/** fetch for this node: global fetch, or a pinned one for TLS nodes (self-signed certs). */
export function nodeFetch(node: FleetNodeEntry): typeof fetch {
  const agent = nodeTlsAgent(node);
  return agent ? pinnedFetch(agent) : fetch;
}

export function nodeUrl(node: FleetNodeEntry, route: string): string {
  return `${node.url.replace(/\/+$/, "")}${route}`;
}

/** GET /v1/info; undefined when the node can't be reached or refuses. */
export async function probeNode(
  node: FleetNodeEntry,
  timeoutMs = 4_000,
): Promise<NodeInfo | undefined> {
  try {
    const res = await nodeFetch(node)(nodeUrl(node, "/v1/info"), {
      headers: nodeHeaders(node),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return undefined;
    return (await res.json()) as NodeInfo;
  } catch {
    return undefined;
  }
}

export interface ProbedNode {
  node: FleetNodeEntry;
  info?: NodeInfo;
}

/**
 * Starts this process has promised a node but the node hasn't counted yet
 * (between the probe and its POST /v1/agents answer). Concurrent "auto"
 * starts see each other here, so they spread instead of piling on one node.
 */
const pendingStarts = new Map<string, number>();

/** Slots this process has reserved on `name` and not yet released. */
export function pendingAgentStarts(name: string): number {
  return pendingStarts.get(name) ?? 0;
}

/** Reserve one start slot on a node; call the returned release exactly once. */
export function reserveAgentStart(name: string): () => void {
  pendingStarts.set(name, pendingAgentStarts(name) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = pendingAgentStarts(name) - 1;
    if (left > 0) pendingStarts.set(name, left);
    else pendingStarts.delete(name);
  };
}

/** Free slots after this process's pending starts. */
export function freeAgentSlots(probed: ProbedNode): number {
  const { info } = probed;
  if (!info) return 0;
  // Under memory/CPU pressure the node takes no new work (self-tuning slots).
  if (info.pressure) return 0;
  return info.slots - info.slotsUsed - pendingAgentStarts(probed.node.name);
}

/**
 * The node can't run an agent on `provider` (it reports its logins and that
 * provider isn't one of them). Older nodes don't report them: undefined.
 */
export function missingProviderProblem(
  probed: ProbedNode,
  provider: string | undefined,
): string | undefined {
  const have = probed.info?.modelProviders;
  if (provider === ANTIGRAVITY_AUTH_KEY && !have?.includes(provider)) {
    return (
      `agy isn't installed and signed in on ${probed.node.name} (Fleet never shares an agy login): ` +
      `install agy there${have ? "" : " and update EZ Coder (`ezcoder node update`)"}, ` +
      `then run \`ezcoder login\` on ${probed.node.name} and choose Antigravity`
    );
  }
  if (!provider || !have || have.includes(provider)) return undefined;
  return (
    `not signed in to ${provider} there (it has ${have.join(", ") || "no logins"}): ` +
    `run \`ezcoder login\` on ${probed.node.name} and choose ${provider}, ` +
    `or give the agent a model from a provider it has`
  );
}

/** Why a probed node can't take an agent now, or undefined when it can. */
export function agentNodeProblem(probed: ProbedNode, provider?: string): string | undefined {
  const { info } = probed;
  if (!info) return "unreachable";
  if (info.dockerOnly) {
    return `Docker-only: it refuses remote agents (run \`ezcoder node config --docker-only off\` there)`;
  }
  if (!info.modelAuth) return "no model credentials (run `ezcoder login` there, or share-auth)";
  const missing = missingProviderProblem(probed, provider);
  if (missing) return missing;
  if (info.pressure) return `busy: ${info.pressure}`;
  if (freeAgentSlots(probed) <= 0) {
    const pending = pendingAgentStarts(probed.node.name);
    return `full (${info.slotsUsed}/${info.slots} slots${pending ? `, ${pending} starting` : ""})`;
  }
  return undefined;
}

/** The node would take an agent once a slot frees (its only problem is being full). */
export function agentNodeOnlyFull(probed: ProbedNode, provider?: string): boolean {
  return (
    !!probed.info &&
    !probed.info.dockerOnly &&
    probed.info.modelAuth &&
    !missingProviderProblem(probed, provider) &&
    freeAgentSlots(probed) <= 0
  );
}

/** `auto`: a node with model credentials and a free slot; most free slots first, then least loaded. */
export function pickAutoNode(
  probed: readonly ProbedNode[],
  provider?: string,
): ProbedNode | undefined {
  return probed
    .filter((candidate) => agentNodeProblem(candidate, provider) === undefined)
    .sort(
      (a, b) =>
        freeAgentSlots(b) - freeAgentSlots(a) ||
        a.info!.load - b.info!.load ||
        a.node.name.localeCompare(b.node.name),
    )[0];
}

export interface SelectAgentNodeOptions {
  file?: string;
  /** Provider the agent will use; nodes not signed in to it are skipped/refused. */
  provider?: string;
  probe?: (node: FleetNodeEntry) => Promise<NodeInfo | undefined>;
}

/**
 * Resolve spawn_agent's `machine` ("auto" or a node name) to a node that can
 * run an agent now. Throws a message the model can act on.
 */
export async function selectAgentNode(
  machine: string,
  options: SelectAgentNodeOptions = {},
): Promise<FleetNodeEntry> {
  const picked = await tryReserveAgentNode(machine, options);
  if ("error" in picked) throw new Error(picked.error);
  picked.release();
  return picked.node;
}

type ReserveAttempt =
  { node: FleetNodeEntry; release: () => void } | { error: string; waitable: boolean };

async function tryReserveAgentNode(
  machine: string,
  options: SelectAgentNodeOptions,
): Promise<ReserveAttempt> {
  const nodes = await readFleetNodes(options.file);
  if (nodes.length === 0) {
    return {
      waitable: false,
      error:
        "No fleet nodes are paired. Pair one with `ezcoder fleet add`, or leave machine unset to run locally.",
    };
  }
  const probe = options.probe ?? ((node: FleetNodeEntry) => probeNode(node));
  if (machine !== "auto") {
    const node = nodes.find((candidate) => candidate.name === machine);
    if (!node) {
      return {
        waitable: false,
        error: `Unknown machine "${machine}". Paired: ${nodes.map((n) => n.name).join(", ")} (or "auto").`,
      };
    }
    const probed = { node, info: await probe(node) };
    // Decide and reserve with no await in between, so concurrent starts see it.
    const problem = agentNodeProblem(probed, options.provider);
    if (problem) {
      return {
        waitable: agentNodeOnlyFull(probed, options.provider),
        error: `Machine "${machine}" can't run an agent now: ${problem}`,
      };
    }
    return { node, release: reserveAgentStart(node.name) };
  }
  const probed = await Promise.all(nodes.map(async (node) => ({ node, info: await probe(node) })));
  const picked = pickAutoNode(probed, options.provider);
  if (!picked) {
    const reasons = probed
      .map((p) => `${p.node.name}: ${agentNodeProblem(p, options.provider)}`)
      .join("; ");
    return {
      waitable: probed.some((p) => agentNodeOnlyFull(p, options.provider)),
      error: `No paired machine can run an agent now (${reasons}).`,
    };
  }
  return { node: picked.node, release: reserveAgentStart(picked.node.name) };
}

export interface AcquireAgentNodeOptions extends SelectAgentNodeOptions {
  /** Give up waiting for a free slot after this long (default 6 h). */
  queueTimeoutMs?: number;
  /** Re-check interval while every usable node is full (default 2 s). */
  pollMs?: number;
  /** Stop waiting (e.g. the agent was killed). */
  cancelled?: () => boolean;
  /** Told once when the start has to wait for a slot. */
  onQueued?: (reason: string) => void;
}

export const DEFAULT_AGENT_QUEUE_TIMEOUT_MS = 6 * 60 * 60_000;

/**
 * Like selectAgentNode, but when the only problem is that every usable node is
 * full, wait (re-checking every pollMs) until a slot frees instead of failing.
 * Returns the node with a start slot reserved; release it once the node has
 * answered the start (accepted or refused).
 */
export async function acquireAgentNode(
  machine: string,
  options: AcquireAgentNodeOptions = {},
): Promise<{ node: FleetNodeEntry; release: () => void }> {
  const deadline = Date.now() + (options.queueTimeoutMs ?? DEFAULT_AGENT_QUEUE_TIMEOUT_MS);
  let told = false;
  for (;;) {
    const attempt = await tryReserveAgentNode(machine, options);
    if ("node" in attempt) return attempt;
    if (!attempt.waitable) throw new Error(attempt.error);
    if (options.cancelled?.()) throw new Error("Cancelled while waiting for a free slot");
    if (Date.now() > deadline) {
      throw new Error(`${attempt.error} Gave up after waiting for a free slot.`);
    }
    if (!told) {
      told = true;
      options.onQueued?.(attempt.error);
    }
    await new Promise((resolve) => setTimeout(resolve, options.pollMs ?? 2_000));
  }
}

/**
 * First EZ Coder release whose agents honour Play's child gate (`EZ_PLAY_JOB_GATE`):
 * risky steps refused, Play's files protected, no agent CLIs. Older nodes ignore it.
 */
export const PLAY_GATE_MIN_VERSION = "6.3.0";

/** Why `name` can't run work below a Play job (its EZ Coder can't enforce the gate), or undefined. */
export function playGateNodeProblem(
  name: string,
  info: Pick<NodeInfo, "version"> | undefined,
): string | undefined {
  if (!info) return `Machine "${name}" is unreachable.`;
  if (info.version && compareVersions(info.version, PLAY_GATE_MIN_VERSION) >= 0) return undefined;
  return (
    `Machine "${name}" runs EZ Coder ${info.version || "(unknown version)"}, which can't enforce ` +
    `Play's safety gate (${PLAY_GATE_MIN_VERSION} or newer is needed). ` +
    `Update it with \`ezcoder fleet update ${name}\`.`
  );
}
