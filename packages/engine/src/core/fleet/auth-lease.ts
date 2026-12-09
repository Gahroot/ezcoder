// Leased model logins for fleet nodes. OAuth providers rotate the refresh token
// on every refresh, so a node holding a copy of ours would sign this machine out
// (or be signed out) at the next refresh. Instead this controller stays the only
// refresher: it refreshes through its own AuthStorage and sends nodes a LEASE,
// the access token alone (`leased: true`, no refresh token). Before it starts a
// remote agent on a node it shared to, and every so often while one runs there,
// it pushes a fresh lease. Logs carry provider and node names only, never values.
import fs from "node:fs";
import os from "node:os";
import {
  ANTIGRAVITY_AUTH_KEY,
  AuthStorage,
  GEMINI_ANTIGRAVITY_KEY,
  getAppPaths,
  log,
  type OAuthCredentials,
} from "@prestyj/core";
import { AUTH_LEASE_FEATURE, type HelloResponse, type ShareAuthRequest } from "./protocol.js";
import {
  nodeFetch,
  nodeHeaders,
  nodeUrl,
  probeNode,
  type FleetNodeEntry,
} from "./remote-agent-nodes.js";

/** Re-push leases at least this often while a remote agent runs. */
export const LEASE_RENEW_INTERVAL_MS = 30 * 60_000;
/** A lease shorter than this is refreshed before it is sent. */
const MIN_LEASE_MS = 10 * 60_000;

/**
 * Model credentials safe to share: provider entries, never local endpoint keys,
 * and never Antigravity (agy holds its own login on each machine).
 */
// agy keeps its own login; the old Google sign-ins are dead and never read.
const NEVER_SHARED = new Set([ANTIGRAVITY_AUTH_KEY, GEMINI_ANTIGRAVITY_KEY, "gemini"]);

export function shareableCredentials(authFile: string): Record<string, unknown> {
  const raw = JSON.parse(fs.readFileSync(authFile, "utf8")) as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(raw).filter(([k]) => !k.startsWith("local:") && !NEVER_SHARED.has(k)),
  );
}

/** This machine's name as a node shows it in a lease ("studio", not "studio.local"). */
export function controllerName(): string {
  return os.hostname().replace(/\.local$/i, "") || "the controller";
}

function refreshTokenOf(value: unknown): string | undefined {
  const token = (value as { refreshToken?: unknown } | null)?.refreshToken;
  return typeof token === "string" && token ? token : undefined;
}

function isLease(value: unknown): boolean {
  return (value as { leased?: unknown } | null)?.leased === true;
}

export interface LeaseBundle {
  /** What to send: leases for OAuth logins, API keys as stored. */
  credentials: Record<string, unknown>;
  providers: string[];
  /** The OAuth logins among them, sent as leases. */
  leased: string[];
  /** Earliest lease expiry (ms), when any. */
  earliestExpiry?: number;
}

export interface LeaseOptions {
  /** auth.json of this controller (default ~/.ezcoder/auth.json). */
  authFile?: string;
  /** Name shown on the node (default: this machine's hostname). */
  leasedFrom?: string;
  /** Only the OAuth leases (renewal: API keys don't change). */
  leasesOnly?: boolean;
  /** Only these providers (storage keys); default: every shareable login. */
  only?: readonly string[];
  /** Tests: the AuthStorage that refreshes. */
  authStorage?: AuthStorage;
}

/**
 * The credentials to send a node. OAuth logins (a stored refresh token) are
 * refreshed here first, through this machine's own AuthStorage, so only this
 * file ever rotates; then sent without the refresh token. A login that can't
 * be refreshed right now is left out (named in the log).
 */
export async function buildShareCredentials(opts: LeaseOptions = {}): Promise<LeaseBundle> {
  const authFile = opts.authFile ?? getAppPaths().authFile;
  let raw: Record<string, unknown>;
  try {
    raw = shareableCredentials(authFile);
  } catch {
    raw = {};
  }
  const storage = opts.authStorage ?? new AuthStorage(authFile);
  const leasedFrom = opts.leasedFrom ?? controllerName();
  const credentials: Record<string, unknown> = {};
  const leased: string[] = [];
  let earliestExpiry: number | undefined;
  for (const [key, value] of Object.entries(raw)) {
    if (opts.only && !opts.only.includes(key)) continue;
    // A lease this machine holds from another controller isn't ours to pass on.
    if (isLease(value)) continue;
    if (!refreshTokenOf(value)) {
      if (!opts.leasesOnly) credentials[key] = value;
      continue;
    }
    let fresh: OAuthCredentials;
    try {
      fresh = await storage.resolveCredentials(key);
      if (fresh.expiresAt - Date.now() < MIN_LEASE_MS) {
        fresh = await storage.resolveCredentials(key, { forceRefresh: true });
      }
    } catch (error) {
      log("WARN", "fleet", "Model login not leased: it could not be refreshed here", {
        provider: key,
        error: error instanceof Error ? error.name : "error",
      });
      continue;
    }
    if (!fresh.accessToken) continue;
    const { refreshToken: _drop, ...rest } = fresh;
    credentials[key] = { ...rest, refreshToken: "", leased: true, leasedFrom };
    leased.push(key);
    earliestExpiry = Math.min(earliestExpiry ?? Infinity, fresh.expiresAt);
  }
  return {
    credentials,
    providers: Object.keys(credentials),
    leased,
    ...(earliestExpiry !== undefined && { earliestExpiry }),
  };
}

/** The node understands leases (older nodes would refresh one and drop it). */
export function supportsAuthLease(info: Pick<HelloResponse, "features"> | undefined): boolean {
  return !!info?.features?.includes(AUTH_LEASE_FEATURE);
}

/**
 * Which logins a node entry was shared: a provider list, "all" for entries
 * written before per-provider sharing (`true`), undefined when none.
 */
export function sharedAuthScope(
  shared: FleetNodeEntry["sharedAuth"],
): readonly string[] | "all" | undefined {
  if (shared === true) return "all";
  if (Array.isArray(shared)) {
    const list = shared.filter((p): p is string => typeof p === "string");
    return list.length ? list : undefined;
  }
  return undefined;
}

/** When to renew next: every 30 min, sooner for short-lived tokens, never under a minute. */
export function nextRenewalMs(earliestExpiry: number | undefined, now = Date.now()): number {
  if (earliestExpiry === undefined) return LEASE_RENEW_INTERVAL_MS;
  const beforeExpiry = earliestExpiry - now - 5 * 60_000;
  return Math.max(60_000, Math.min(LEASE_RENEW_INTERVAL_MS, beforeExpiry));
}

/**
 * Best effort: push fresh leases to a node this controller shared its login
 * with. Never throws; a node with its own login for a provider keeps it.
 * Returns the earliest expiry sent (for scheduling the next renewal).
 */
export async function renewNodeLease(
  node: FleetNodeEntry,
  opts: LeaseOptions = {},
): Promise<{ renewed: string[]; earliestExpiry?: number }> {
  const scope = sharedAuthScope(node.sharedAuth);
  if (!scope) return { renewed: [] };
  try {
    // An older node would refresh a lease and drop it: skip it (share-auth asks to update it).
    if (!supportsAuthLease(await probeNode(node))) {
      log("INFO", "fleet", "Model login lease not renewed: the node predates leases", {
        node: node.name,
      });
      return { renewed: [] };
    }
    const bundle = await buildShareCredentials({
      ...opts,
      leasesOnly: true,
      ...(scope !== "all" && { only: scope }),
    });
    if (!bundle.leased.length) return { renewed: [] };
    const body: ShareAuthRequest = { credentials: bundle.credentials, keepOwn: true };
    const res = await nodeFetch(node)(nodeUrl(node, "/v1/auth"), {
      method: "POST",
      headers: { ...nodeHeaders(node), "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      log("WARN", "fleet", "Model login lease not renewed", {
        node: node.name,
        status: res.status,
      });
      return { renewed: [] };
    }
    const answer = (await res.json().catch(() => ({}))) as { providers?: unknown };
    const renewed = Array.isArray(answer.providers)
      ? answer.providers.filter((p): p is string => typeof p === "string")
      : bundle.leased;
    log("INFO", "fleet", "Model login lease renewed", { node: node.name, providers: renewed });
    return {
      renewed,
      ...(bundle.earliestExpiry !== undefined && { earliestExpiry: bundle.earliestExpiry }),
    };
  } catch (error) {
    log("WARN", "fleet", "Model login lease not renewed", {
      node: node.name,
      error: error instanceof Error ? error.message : String(error),
    });
    return { renewed: [] };
  }
}
