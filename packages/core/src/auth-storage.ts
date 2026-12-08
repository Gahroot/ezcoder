import fs from "node:fs/promises";
import { readFileSync } from "node:fs";
import crypto from "node:crypto";
import { getAppPaths } from "./paths.js";
import type { OAuthCredentials } from "./oauth/types.js";
import { refreshAnthropicToken } from "./oauth/anthropic.js";
import { refreshOpenAIToken } from "./oauth/openai.js";
import { refreshKimiToken } from "./oauth/kimi.js";
import { refreshXaiToken } from "./oauth/xai.js";
import { discoverAntigravityAccount, refreshAntigravityToken } from "./oauth/antigravity.js";
import { withFileLock } from "./file-lock.js";
import { log } from "./logger.js";
import { isHiddenProvider } from "./hidden-providers.js";
import {
  CLAUDE_CODE_AUTH_KEY,
  CLAUDE_CODE_AUTH_MARKER,
  isClaudeCodeAuthMarker,
} from "./claude-code/runtime.js";
import {
  ANTIGRAVITY_WIRE_MODELS,
  antigravityCatalogueHas,
  LOCAL_NO_API_KEY,
  ProviderError,
} from "@prestyj/ai";
import { detectMiniMaxBaseUrl } from "./minimax-region.js";
import { XIAOMI_TOKEN_PLAN_BASE_URLS, detectXiaomiTokenPlanBaseUrl } from "./xiaomi-region.js";

type AuthData = Record<string, OAuthCredentials>;

/**
 * Storage key for Kimi Code OAuth credentials. Kept distinct from the
 * `moonshot` API-key entry so a user can configure BOTH and we always
 * prefer OAuth for the logical `moonshot` provider.
 */
export const MOONSHOT_OAUTH_KEY = "moonshot-oauth";

/**
 * Storage key for Grok (xAI) subscription OAuth credentials. Kept distinct from
 * the `xai` API-key entry for the same reason as Kimi's: a user may configure
 * BOTH — a SuperGrok/X Premium subscription plus a metered console key — and we
 * always prefer OAuth for the logical `xai` provider.
 */
export const XAI_OAUTH_KEY = "xai-oauth";

// The legacy `gemini` OAuth entry is intentionally neither used nor migrated.
export const GEMINI_API_KEY = "gemini-api";
/** auth.json key for the opt-in Google Antigravity sign-in (Google AI Pro/Ultra plan). */
export const GEMINI_ANTIGRAVITY_KEY = "gemini-antigravity";

/**
 * A provider that can hold two credentials at once: a refreshable subscription
 * OAuth token and a static API key. One policy governs all of them — see
 * {@link DUAL_AUTH_PROVIDERS} — so adding a provider here is enough to give it
 * OAuth-first resolution, usage-exhaustion fallback, per-method logout and the
 * matching UI affordances.
 */
export interface DualAuthProvider {
  /** Logical provider id. */
  provider: string;
  /** Storage key holding the API key (the provider id, except Gemini's `gemini-api`). */
  apiKeyKey: string;
  /** Storage key holding the OAuth credential. */
  oauthKey: string;
  /** Human label for the OAuth credential (log/UI wording). */
  oauthLabel: string;
  /** Human label for the API-key credential (log/UI wording). */
  apiKeyLabel: string;
  /** What the user should do to restore OAuth after it went invalid. */
  restoreHint: string;
}

/**
 * Providers offering subscription OAuth *and* an API key. The resolution policy
 * is identical for every entry:
 *
 *  1. OAuth wins whenever it is configured — it is the cheaper, subscription
 *     credential, and the one the user opted into most recently.
 *  2. If OAuth's usage window is exhausted (marked by the agent loop when the
 *     subscription endpoint rejects with a usage/quota stop) the API key serves
 *     until the mark lapses — but only when a key is actually configured, so
 *     OAuth-only users still see the real usage-limit error and its reset time.
 *  3. If OAuth's refresh token is dead, fall back to the API key and log loudly:
 *     it is a billing switch (subscription → metered), not a detail.
 */
const DUAL_AUTH_PROVIDERS: readonly DualAuthProvider[] = [
  {
    provider: "moonshot",
    apiKeyKey: "moonshot",
    oauthKey: MOONSHOT_OAUTH_KEY,
    oauthLabel: "Kimi OAuth",
    apiKeyLabel: "Moonshot API key",
    restoreHint: 'Run "ezcoder login" and choose Kimi OAuth to restore OAuth auth.',
  },
  {
    provider: "xai",
    apiKeyKey: "xai",
    oauthKey: XAI_OAUTH_KEY,
    oauthLabel: "Grok OAuth",
    apiKeyLabel: "xAI API key",
    restoreHint: 'Run "ezcoder login" and choose Grok OAuth to restore OAuth auth.',
  },
  {
    // Only Gemini models with an Antigravity wire id list the sign-in in their
    // storage keys (model-registry), so the rest resolve the key alone.
    provider: "gemini",
    apiKeyKey: GEMINI_API_KEY,
    oauthKey: GEMINI_ANTIGRAVITY_KEY,
    oauthLabel: "Google sign-in",
    apiKeyLabel: "Google AI Studio API key",
    restoreHint: "Sign in again under Gemini to restore the Google sign-in.",
  },
];

/** Dual-auth policy for a logical provider, or undefined if it has just one method. */
export function dualAuthProvider(provider: string): DualAuthProvider | undefined {
  return DUAL_AUTH_PROVIDERS.find((entry) => entry.provider === provider);
}

/** Dual-auth policy keyed by the OAuth storage key (the reverse lookup). */
export function dualAuthProviderByOAuthKey(storageKey: string): DualAuthProvider | undefined {
  return DUAL_AUTH_PROVIDERS.find((entry) => entry.oauthKey === storageKey);
}

/** The OAuth storage key for a dual-auth provider, if it has one. */
export function oauthStorageKey(provider: string): string | undefined {
  return dualAuthProvider(provider)?.oauthKey;
}

/**
 * Both storage keys a dual-auth provider may hold, in resolution order
 * (OAuth first). Single-method providers yield just their own key.
 */
export function providerStorageKeys(provider: string): string[] {
  const dual = dualAuthProvider(provider);
  return dual ? [dual.oauthKey, dual.apiKeyKey] : [provider];
}

/** The usable API-key credential of a dual-auth provider (Gemini's gets its endpoint pinned). */
function dualApiKey(data: AuthData, dual: DualAuthProvider): OAuthCredentials | undefined {
  return dual.provider === "gemini" ? geminiApiKey(data) : data[dual.apiKeyKey];
}

/**
 * Storage key for the Xiaomi API Credits credential (`https://api.xiaomimimo.com/v1`).
 * Kept distinct from the `xiaomi` Token Plan entry (`token-plan-sgp.xiaomimimo.com`)
 * so a user can configure BOTH — every MiMo model (`mimo-v2.6-pro`, `-flash`, and
 * `-pro-ultraspeed`, which Token Plan Pro/Max serve) prefers the Token Plan and
 * falls back to API Credits when only that's configured. Which key(s) a model tries, and in what
 * order, is decided per-model via `getAuthStorageKeys()` in model-registry.ts.
 */
export const XIAOMI_CREDITS_KEY = "xiaomi-credits";

const XIAOMI_CREDITS_BASE_URL = "https://api.xiaomimimo.com/v1";

/**
 * Pin a host on a Xiaomi credential saved without one (older logins). The
 * transport can't tell which key a host-less credential came from, and it
 * defaults UltraSpeed to the API Credits host, where a Token Plan key fails.
 */
function withXiaomiHost(key: string, creds: OAuthCredentials): OAuthCredentials {
  if (creds.baseUrl) return creds;
  if (key === "xiaomi") return { ...creds, baseUrl: XIAOMI_TOKEN_PLAN_BASE_URLS[0] };
  if (key === XIAOMI_CREDITS_KEY) return { ...creds, baseUrl: XIAOMI_CREDITS_BASE_URL };
  return creds;
}

/** Public Gemini API (AI Studio key). The transport routes on this base URL. */
export const GEMINI_API_KEY_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";

function geminiApiKey(data: AuthData): OAuthCredentials | undefined {
  const creds = data[GEMINI_API_KEY];
  if (typeof creds?.accessToken !== "string" || !creds.accessToken.trim() || creds.refreshToken) {
    return undefined;
  }
  return { ...creds, baseUrl: GEMINI_API_KEY_BASE_URL };
}

/**
 * Prefix for local-endpoint credentials (`local:ollama`, `local:lmstudio`, …).
 * One entry per endpoint, each carrying that endpoint's `baseUrl`, so the
 * existing `resolveCredentials({ storageKeys })` override resolves a local model
 * with no new code path. Kept in sync with `localAuthStorageKey()` in
 * local-models.ts.
 */
export const LOCAL_AUTH_KEY_PREFIX = "local:";

/** A century — local endpoints have no token lifetime, so never expire them. */
const LOCAL_CREDENTIAL_LIFETIME_MS = 100 * 365 * 24 * 60 * 60 * 1000;

/**
 * The credential entry whose baseUrl applies right now. For a dual-auth provider
 * this mirrors resolveCredentials' preference: the OAuth entry, sidelined to the
 * API key only while its usage window is exhausted and a key is configured.
 * Shared by {@link AuthStorage.getStoredBaseUrl} and {@link readStoredBaseUrlSync}
 * so both paths agree on the active endpoint.
 */
function activeBaseUrlEntry(data: AuthData, provider: string): OAuthCredentials | undefined {
  const dual = dualAuthProvider(provider);
  if (dual) {
    const oauth = data[dual.oauthKey];
    const apiKey = dualApiKey(data, dual);
    if (oauth) {
      const exhaustedUntil = oauth.usageExhaustedUntil ?? 0;
      if (Date.now() < exhaustedUntil && apiKey) return apiKey;
      return oauth;
    }
    return apiKey;
  }
  return data[provider];
}

// Shared across AuthStorage instances (one per app window). An inconclusive
// answer (offline) is retried after a while instead of on every request.
const MINIMAX_REGION_RETRY_MS = 5 * 60 * 1000;
const miniMaxRegionProbes = new Map<string, { at: number; result: Promise<string | undefined> }>();

function cachedMiniMaxRegion(apiKey: string): Promise<string | undefined> {
  const cached = miniMaxRegionProbes.get(apiKey);
  if (cached && Date.now() - cached.at < MINIMAX_REGION_RETRY_MS) return cached.result;
  const result = detectMiniMaxBaseUrl(apiKey).catch(() => undefined);
  miniMaxRegionProbes.set(apiKey, { at: Date.now(), result });
  return result;
}

/**
 * Synchronous baseUrl read straight from the auth file, for boot paths that
 * need the active endpoint before an AuthStorage instance exists (e.g. the
 * CLI's sync main()). Missing/corrupt files yield undefined — callers treat
 * that as the provider's public endpoint. Read-only: safe without the file
 * lock (a torn mid-write read just falls back to undefined).
 */
export function readStoredBaseUrlSync(authFile: string, provider: string): string | undefined {
  try {
    const data = JSON.parse(readFileSync(authFile, "utf-8")) as AuthData;
    return activeBaseUrlEntry(data, provider)?.baseUrl;
  } catch {
    return undefined;
  }
}

/**
 * Proactive-refresh threshold, ported from MoonshotAI/kimi-code's OAuthManager
 * (`defaultRefreshThreshold`): refresh when the token is within
 * `max(MIN_REFRESH_THRESHOLD_MS, lifetime * REFRESH_THRESHOLD_RATIO)` of expiry.
 *
 * A flat skew is wrong for short-lived tokens. Kimi access tokens live only
 * 15 min, so a 60s skew rode them to the boundary and reliably 401'd — misread
 * as a dead credential, silently falling back to a static API key (or hard-
 * failing the run when a concurrent-session refresh race rotated the token).
 * Scaling by lifetime refreshes a 15-min token at its 7.5-min halfway point,
 * and never earlier than 5 min before expiry for longer-lived tokens.
 */
const MIN_REFRESH_THRESHOLD_MS = 300_000;
const REFRESH_THRESHOLD_RATIO = 0.5;

function refreshThresholdMs(creds: OAuthCredentials): number {
  const lifetimeMs = (creds.expiresIn ?? 0) * 1000;
  return Math.max(MIN_REFRESH_THRESHOLD_MS, lifetimeMs * REFRESH_THRESHOLD_RATIO);
}

/**
 * How long a usage-exhausted mark holds when the provider gave no reset time.
 * Short on purpose: after it lapses we try the preferred (OAuth) credential
 * again — if the window is still out, the caller re-marks and falls back again,
 * costing one rejected request per window instead of sticking to the fallback
 * key forever.
 */
const USAGE_EXHAUSTED_DEFAULT_MS = 15 * 60 * 1000;

/** Providers whose credentials are static API keys (no refresh mechanism). */
const STATIC_API_KEY_PROVIDERS = new Set([
  "glm",
  "moonshot",
  "xiaomi",
  "minimax",
  "deepseek",
  "openrouter",
  "huggingface",
  "sakana",
  "xai",
  // AI Studio key; the Antigravity sign-in is refreshable and exempted like the other dual OAuth keys.
  "gemini",
  // Local endpoints: a fixed (usually placeholder) key, never refreshable.
  "local",
]);

export class AuthStorage {
  private data: AuthData = {};
  private filePath: string;
  private loaded = false;
  /**
   * inode+mtime+size of the cached file (`size: -1` = no file). The inode
   * detects atomic replacements with equal size within one filesystem clock tick.
   * auth.json is shared: the desktop app writes API keys and disconnects
   * NATIVELY (so they work with no daemon running), and every window/process has
   * its own AuthStorage. A load-once cache therefore goes stale — the sidecar
   * would keep listing models for a provider just disconnected, and hide the
   * ones just connected, until the daemon restarted.
   */
  private snapshotMtimeMs = 0;
  private snapshotSize = -1;
  private snapshotIno = 0;
  /** Per-provider lock to serialize concurrent refresh calls. */
  private refreshLocks = new Map<string, Promise<OAuthCredentials>>();

  private readonly detectMiniMaxRegion: (apiKey: string) => Promise<string | undefined>;
  private readonly detectXiaomiCluster: (apiKey: string) => Promise<string | undefined>;

  constructor(
    filePath?: string,
    options?: {
      detectMiniMaxBaseUrl?: (apiKey: string) => Promise<string | undefined>;
      detectXiaomiTokenPlanBaseUrl?: (apiKey: string) => Promise<string | undefined>;
    },
  ) {
    this.filePath = filePath ?? getAppPaths().authFile;
    this.detectMiniMaxRegion = options?.detectMiniMaxBaseUrl ?? cachedMiniMaxRegion;
    this.detectXiaomiCluster =
      options?.detectXiaomiTokenPlanBaseUrl ?? detectXiaomiTokenPlanBaseUrl;
  }

  /** Path to the on-disk auth file. Useful for status output. */
  get path(): string {
    return this.filePath;
  }

  /** Storage keys holding a fleet lease (an access token another machine shared and renews). */
  async listLeasedProviders(): Promise<string[]> {
    await this.ensureFresh();
    return Object.keys(this.data).filter((key) => isLeasedCredential(this.data[key]));
  }

  /** List provider keys with stored credentials. */
  async listProviders(): Promise<string[]> {
    await this.ensureFresh();
    const providers = Object.keys(this.data).flatMap((key) => {
      if (key === "gemini") return [];
      if (key === GEMINI_API_KEY) return geminiApiKey(this.data) ? ["gemini"] : [];
      if (key === GEMINI_ANTIGRAVITY_KEY) return ["gemini"];
      return [key];
    });
    return [...new Set(providers)];
  }

  /** True if credentials exist for `provider`. */
  async hasCredentials(provider: string): Promise<boolean> {
    await this.ensureFresh();
    return Boolean(this.data[provider]);
  }

  /**
   * First key in `keys` (in order) that has stored credentials, or `undefined`
   * if none do. Mirrors the first-match logic `resolveCredentials({ storageKeys })`
   * uses internally — callers that need to know WHICH credential will actually
   * be used (e.g. to clear the right one after a 401) call this directly
   * instead of re-deriving the same order.
   */
  async pickStorageKey(keys: string[]): Promise<string | undefined> {
    await this.ensureFresh();
    return keys.find((key) => Boolean(this.data[key]));
  }

  /**
   * True if the user has any usable auth for the logical provider. For a
   * dual-auth provider (Kimi/Grok) either the OAuth credential or the API key
   * satisfies it.
   */
  async hasProviderAuth(provider: string): Promise<boolean> {
    // A hidden provider counts as not connected, so pickers and startup skip
    // it even when old credentials are still on disk.
    if (isHiddenProvider(provider)) return false;
    await this.ensureFresh();
    const dual = dualAuthProvider(provider);
    if (dual) {
      return Boolean(this.data[dual.oauthKey] || dualApiKey(this.data, dual));
    }
    if (provider === "xiaomi") {
      return Boolean(this.data["xiaomi"] || this.data[XIAOMI_CREDITS_KEY]);
    }
    // The optional Claude Code route signs in with a marker, not a token.
    if (provider === "anthropic" && isClaudeCodeAuthMarker(this.data[CLAUDE_CODE_AUTH_KEY])) {
      return true;
    }
    // `local` has no single credential — any configured endpoint counts.
    if (provider === "local") {
      return Object.keys(this.data).some((key) => key.startsWith(LOCAL_AUTH_KEY_PREFIX));
    }
    return Boolean(this.data[provider]);
  }

  /** True when the user signed in with Claude through Claude Code (marker only, no token). */
  async hasClaudeCodeLogin(): Promise<boolean> {
    await this.ensureFresh();
    return isClaudeCodeAuthMarker(this.data[CLAUDE_CODE_AUTH_KEY]);
  }

  /** Record a Claude Code sign-in. Claude Code keeps the token; auth.json gets only the marker. */
  async setClaudeCodeLogin(): Promise<void> {
    await this.mutateLatest((latest) => {
      latest[CLAUDE_CODE_AUTH_KEY] = { ...CLAUDE_CODE_AUTH_MARKER } as unknown as OAuthCredentials;
    });
  }

  async clearClaudeCodeLogin(): Promise<void> {
    await this.clearCredentials(CLAUDE_CODE_AUTH_KEY);
  }

  /** Endpoint ids that currently have a `local:<id>` credential stored. */
  async listLocalEndpointIds(): Promise<string[]> {
    await this.ensureLoaded();
    return Object.keys(this.data)
      .filter((key) => key.startsWith(LOCAL_AUTH_KEY_PREFIX))
      .map((key) => key.slice(LOCAL_AUTH_KEY_PREFIX.length));
  }

  /**
   * Write (or refresh) the credential for one local endpoint. The `baseUrl` is
   * what `effectiveBaseUrl` later picks up, and `accessToken` is the endpoint's
   * key — a placeholder for the servers that ignore it.
   */
  async setLocalEndpoint(endpointId: string, baseUrl: string, apiKey?: string): Promise<void> {
    await this.setCredentials(`${LOCAL_AUTH_KEY_PREFIX}${endpointId}`, {
      accessToken: apiKey && apiKey.length > 0 ? apiKey : LOCAL_NO_API_KEY,
      refreshToken: "",
      expiresAt: Date.now() + LOCAL_CREDENTIAL_LIFETIME_MS,
      baseUrl,
    });
  }

  /** Remove one local endpoint's credential. No-op when it isn't stored. */
  async removeLocalEndpoint(endpointId: string): Promise<void> {
    await this.clearCredentials(`${LOCAL_AUTH_KEY_PREFIX}${endpointId}`);
  }

  /**
   * True if the active credential for `provider` is a static API key with no
   * refresh mechanism. For a dual-auth provider this is only true when its OAuth
   * credential is absent or sidelined (a live OAuth credential is refreshable).
   * `storageKeys` (the model's keys) matter for Gemini only: a model without the
   * sign-in in its keys always runs on the AI Studio key.
   */
  async isStaticApiKey(provider: string, storageKeys?: string[]): Promise<boolean> {
    await this.ensureFresh();
    const dual = dualAuthProvider(provider);
    const oauthInScope =
      provider !== "gemini" || !storageKeys || storageKeys.includes(GEMINI_ANTIGRAVITY_KEY);
    const oauthCreds = dual && oauthInScope ? this.data[dual.oauthKey] : undefined;
    if (dual && oauthCreds) {
      // A usage-exhausted OAuth credential with an API key configured means
      // the API key is what actually resolves right now — treat it as the
      // static key it is (so a 401 clears the key instead of pointlessly
      // force-refreshing the sidelined OAuth token).
      const exhaustedUntil = oauthCreds.usageExhaustedUntil ?? 0;
      const apiKeyActive = Date.now() < exhaustedUntil && Boolean(dualApiKey(this.data, dual));
      if (!apiKeyActive) return false;
    }
    return STATIC_API_KEY_PROVIDERS.has(provider);
  }

  /**
   * The base URL on the credential that is active right now, if any.
   * Synchronous — call only after load()/resolveCredentials() populated the
   * snapshot. For a dual-auth provider this is the subscription endpoint (Kimi
   * For Coding, the Grok CLI proxy) whenever the OAuth entry is the one
   * resolveCredentials would serve (i.e. not currently usage-exhausted with an
   * API key configured).
   */
  getStoredBaseUrl(provider: string): string | undefined {
    return activeBaseUrlEntry(this.data, provider)?.baseUrl;
  }

  async load(): Promise<void> {
    // A reload (the file changed under us) is routine — log it once at first
    // load so ~/.ezcoder/debug.log doesn't fill with identical lines on every read.
    const first = !this.loaded;
    await withFileLock(this.filePath, async () => {
      try {
        const content = await fs.readFile(this.filePath, "utf-8");
        this.data = JSON.parse(content) as AuthData;
        if (first) {
          log("INFO", "auth", `Loaded credentials from ${this.filePath}`, {
            providers: Object.keys(this.data).join(",") || "(none)",
          });
        }
      } catch (err) {
        this.data = {};
        const code = (err as NodeJS.ErrnoException).code;
        if (code === "ENOENT") {
          if (first) log("INFO", "auth", `No auth file found at ${this.filePath} (first run)`);
        } else {
          log(
            "ERROR",
            "auth",
            `Failed to load auth file: ${err instanceof Error ? err.message : String(err)}`,
            { path: this.filePath, code: code ?? "unknown" },
          );
        }
      }
    });
    this.loaded = true;
    await this.rememberSnapshot();
  }

  private async ensureLoaded(): Promise<void> {
    if (!this.loaded) await this.load();
  }

  /**
   * Force a re-read from disk, discarding the in-memory cache. Needed when
   * another process mutates the auth file out-of-band — e.g. the desktop app
   * writes API keys natively without going through this instance.
   */
  async reload(): Promise<void> {
    this.loaded = false;
    await this.load();
  }

  /**
   * Like {@link ensureLoaded}, but re-reads when the file changed since this
   * snapshot — a cheap stat, not a re-parse. Used by the "what is connected?"
   * readers, which must reflect writes made by another window, the CLI, or the
   * desktop app's native (daemon-free) API-key and disconnect paths.
   *
   * Deliberately NOT used by {@link resolveCredentials}: that path compares the
   * caller's snapshot against the latest file to detect a concurrent re-login,
   * and silently refreshing this instance's view first would destroy the
   * evidence that the token it just had rejected has already been replaced.
   */
  private async ensureFresh(): Promise<void> {
    if (!this.loaded) {
      await this.load();
      return;
    }
    let changed: boolean;
    try {
      const stat = await fs.stat(this.filePath);
      changed =
        stat.ino !== this.snapshotIno ||
        stat.mtimeMs !== this.snapshotMtimeMs ||
        stat.size !== this.snapshotSize;
    } catch {
      // File is gone (logged out everywhere) — reload only if we still hold one.
      changed = this.snapshotSize !== -1;
    }
    if (changed) await this.load();
  }

  /** Record the file identity behind the current snapshot. */
  private async rememberSnapshot(): Promise<void> {
    try {
      const stat = await fs.stat(this.filePath);
      this.snapshotMtimeMs = stat.mtimeMs;
      this.snapshotSize = stat.size;
      this.snapshotIno = stat.ino;
    } catch {
      this.snapshotMtimeMs = 0;
      this.snapshotSize = -1;
      this.snapshotIno = 0;
    }
  }

  /**
   * Apply one provider-scoped mutation to the latest on-disk snapshot.
   * AuthStorage instances live in every app session/process, so writing this
   * instance's cached snapshot can erase credentials another instance just
   * added. The file lock only serializes writers; the re-read prevents stale
   * full-file overwrites.
   */
  private async mutateLatest(mutator: (data: AuthData) => void): Promise<void> {
    await this.ensureLoaded();
    await withFileLock(this.filePath, async () => {
      const latest = await readAuthData(this.filePath);
      mutator(latest);
      await atomicWriteFile(this.filePath, JSON.stringify(latest, null, 2));
      this.data = latest;
    });
    await this.rememberSnapshot();
  }

  private async reloadLatest(): Promise<void> {
    await withFileLock(this.filePath, async () => {
      this.data = await readAuthData(this.filePath);
    });
    await this.rememberSnapshot();
  }

  async getCredentials(provider: string): Promise<OAuthCredentials | undefined> {
    await this.ensureFresh();
    return this.data[provider];
  }

  /**
   * A MiniMax key saved without an endpoint (every key, until its first use)
   * gets the endpoint of the region that issued it, saved so the check runs
   * once. Without this a Mainland China key went to the Global API, got a 401,
   * and was deleted as invalid.
   */
  private async withMiniMaxRegion(creds: OAuthCredentials): Promise<OAuthCredentials> {
    const baseUrl = await this.detectMiniMaxRegion(creds.accessToken);
    if (!baseUrl) return creds;
    log("INFO", "auth", `MiniMax key belongs to ${baseUrl} — saved for future requests`);
    await this.mutateLatest((latest) => {
      const current = latest["minimax"];
      // Only annotate the key that was probed; a key replaced meanwhile is re-checked.
      if (current?.accessToken === creds.accessToken && !current.baseUrl) {
        current.baseUrl = baseUrl;
      }
    });
    return { ...creds, baseUrl };
  }

  async setCredentials(provider: string, creds: OAuthCredentials): Promise<void> {
    await this.mutateLatest((latest) => {
      latest[provider] = creds;
    });
  }

  /**
   * After a 401, move a regional key to the cluster that issued it instead of
   * treating it as invalid. Only the Xiaomi Token Plan is regional: every key
   * used to go to Singapore, so Europe and China keys were rejected and deleted.
   * Returns the new base URL, or undefined when no other cluster accepts the key.
   */
  async relocateRegionalApiKey(storageKeys: string[]): Promise<string | undefined> {
    const key = await this.pickStorageKey(storageKeys);
    const creds = key === "xiaomi" ? this.data[key] : undefined;
    if (!creds) return undefined;
    const baseUrl = await this.detectXiaomiCluster(creds.accessToken);
    if (!baseUrl || baseUrl === creds.baseUrl) return undefined;
    await this.mutateLatest((latest) => {
      const current = latest["xiaomi"];
      if (current?.accessToken === creds.accessToken) current.baseUrl = baseUrl;
    });
    log("INFO", "auth", `Xiaomi Token Plan key belongs to ${baseUrl} — saved for future requests`);
    return baseUrl;
  }

  // Keeps local-endpoint keys: they're the user's own config, and a 401 there is often a busy gateway.
  async clearRejectedApiKey(storageKey: string): Promise<boolean> {
    if (storageKey.startsWith(LOCAL_AUTH_KEY_PREFIX)) return false;
    // A fleet lease belongs to the controller, which renews it: never delete it on a 401.
    await this.ensureFresh();
    if (isLeasedCredential(this.data[storageKey])) return false;
    // The Google sign-in is OAuth, not a key: a 401 there refreshes instead.
    if (storageKey === GEMINI_ANTIGRAVITY_KEY) return false;
    await this.clearCredentials(storageKey);
    return true;
  }

  async clearCredentials(provider: string): Promise<void> {
    await this.mutateLatest((latest) => {
      delete latest[provider];
    });
  }

  /**
   * Mark the credential stored under `storageKey` as usage-exhausted until
   * `resetsAt` (unix SECONDS, from the provider's rate-limit response) or a
   * 15-minute default when no reset time is known. While the mark is in the
   * future, `resolveCredentials("moonshot")` serves the Moonshot API key
   * instead of the subscription OAuth credential (when both are configured) — OAuth
   * stays the preferred credential and is retried automatically once the mark
   * lapses. Persisted to auth.json so a restart (or another ezcoder-app window)
   * doesn't burn a request rediscovering the same exhausted window. No-op if
   * nothing is stored under `storageKey`.
   */
  async markUsageExhausted(storageKey: string, resetsAt?: number): Promise<void> {
    const until =
      resetsAt !== undefined && resetsAt * 1000 > Date.now()
        ? resetsAt * 1000
        : Date.now() + USAGE_EXHAUSTED_DEFAULT_MS;
    let marked = false;
    await this.mutateLatest((latest) => {
      const creds = latest[storageKey];
      if (!creds) return;
      creds.usageExhaustedUntil = until;
      marked = true;
    });
    if (!marked) return;
    log(
      "WARN",
      "auth",
      `Marked ${storageKey} usage-exhausted until ${new Date(until).toISOString()}`,
    );
  }

  async clearAll(): Promise<void> {
    await this.mutateLatest((latest) => {
      for (const key of Object.keys(latest)) {
        if (key !== "gemini") delete latest[key];
      }
    });
  }

  /**
   * Returns valid credentials, auto-refreshing if expired.
   *
   * If `forceRefresh` is true, refreshes even if the token hasn't expired
   * (useful when the provider rejects a token with 401 before its stored
   * expiry). Callers recovering from a rejection should also pass
   * `rejectedToken` — see the stampede guard below.
   *
   * Throws if not logged in.
   */
  async resolveCredentials(
    provider: string,
    opts?: {
      forceRefresh?: boolean;
      storageKeys?: string[];
      /**
       * The access token the provider just rejected. Refreshing an OAuth grant
       * invalidates the previous access token, so N processes sharing auth.json
       * (app windows, CLI sessions, the usage poller) can otherwise revoke each
       * other in a loop: each one force-refreshes on 401, and every refresh kills
       * the token the others still hold. Naming the rejected token lets the
       * refresh path tell "this credential is genuinely dead" from "someone else
       * already rotated it" and simply adopt the newer on-disk credential.
       */
      rejectedToken?: string;
      /** Registry model id. Gemini uses it to check the sign-in's model catalogue. */
      model?: string;
    },
  ): Promise<OAuthCredentials> {
    // Even an old model's storage-key list cannot opt back into Code Assist.
    if (provider === "gemini" || provider === GEMINI_API_KEY) {
      return await this.resolveGemini(provider, opts);
    }

    // Pick up a rotation performed by another process before serving a cached
    // token. Long-lived processes (the desktop sidecar runs for days) would
    // otherwise keep handing out an access token that a sibling's refresh
    // already invalidated — the "it logged me out again" failure.
    //
    // Skipped for a forced refresh on purpose: that path compares the caller's
    // snapshot against the latest file to detect a concurrent re-login, and
    // refreshing this instance's view first would destroy that evidence.
    if (opts?.forceRefresh) {
      await this.ensureLoaded();
    } else {
      await this.ensureFresh();
    }

    // A failed refresh removes the credential from this session's cache. If
    // the user then re-logs in through another app session, recover that new
    // on-disk credential instead of remaining "not logged in" until restart.
    const directStorageKeys =
      opts?.storageKeys && !(opts.storageKeys.length === 1 && opts.storageKeys[0] === provider)
        ? opts.storageKeys
        : providerStorageKeys(provider);
    if (!directStorageKeys.some((key) => Boolean(this.data[key]))) {
      await this.reloadLatest();
    }

    // Explicit ordered storage-key override (e.g. Xiaomi: prefer the Token
    // Plan credential, fall back to API Credits if only that's configured).
    // Bypasses the provider-name resolution below entirely when given —
    // these are always static API keys with no refresh mechanism, so a
    // direct first-match lookup is correct. A single-entry list equal to
    // `[provider]` falls through to normal resolution below.
    if (opts?.storageKeys && !(opts.storageKeys.length === 1 && opts.storageKeys[0] === provider)) {
      for (const key of opts.storageKeys) {
        const creds = this.data[key];
        if (!creds) continue;
        // An OAuth storage key (e.g. Kimi sign-in for an OAuth-only model) must
        // still refresh, so resolve it as its own provider instead of returning
        // a possibly expired token.
        if (key !== provider && dualAuthProviderByOAuthKey(key)) {
          return await this.resolveCredentials(key, {
            ...(opts.forceRefresh ? { forceRefresh: true } : {}),
            ...(opts.rejectedToken !== undefined ? { rejectedToken: opts.rejectedToken } : {}),
          });
        }
        // The provider's own key may still need OAuth refresh.
        if (key === provider) {
          return await this.resolveCredentials(provider, {
            ...(opts.forceRefresh ? { forceRefresh: true } : {}),
            ...(opts.rejectedToken !== undefined ? { rejectedToken: opts.rejectedToken } : {}),
          });
        }
        return withXiaomiHost(key, creds);
      }
      throw new NotLoggedInError(provider);
    }

    // Signed in with Claude through Claude Code (an optional route next to the
    // Claude sign-in): Claude Code holds the token, so there is none to hand out.
    if (
      provider === "anthropic" &&
      !this.data.anthropic &&
      isClaudeCodeAuthMarker(this.data[CLAUDE_CODE_AUTH_KEY])
    ) {
      return { accessToken: "", refreshToken: "", expiresAt: Number.MAX_SAFE_INTEGER };
    }

    // Prefer subscription OAuth over the API key for a dual-auth provider
    // (Kimi/Grok). When an OAuth credential exists, resolve (and refresh) that
    // instead — this is the "default to OAuth first" rule.
    const dual = dualAuthProvider(provider);
    const dualOAuthCreds = dual ? this.data[dual.oauthKey] : undefined;
    if (dual && dualOAuthCreds) {
      // OAuth plan usage window exhausted (marked by the agent loop when the
      // subscription endpoint rejected with a usage/quota stop). Serve the API
      // key while the window recovers — but ONLY when one is configured; with no
      // API key the OAuth credential still resolves so the real usage-limit
      // error (with its reset time) surfaces to the user instead of a
      // misleading "not logged in".
      const exhaustedUntil = dualOAuthCreds.usageExhaustedUntil ?? 0;
      const dualKey = dualApiKey(this.data, dual);
      if (Date.now() < exhaustedUntil && dualKey) {
        log(
          "WARN",
          "auth",
          `${dual.oauthLabel} usage window is exhausted — using the ${dual.apiKeyLabel} until ` +
            `${new Date(exhaustedUntil).toISOString()} (OAuth resumes automatically).`,
        );
        return dualKey;
      }
      try {
        // Do NOT forward `storageKeys` here: the caller's keys (e.g.
        // AgentSession's ["moonshot"]) no longer match the recursive
        // provider ("moonshot-oauth"), so forwarding them tripped the
        // storage-key override branch — silently returning the raw API key
        // when both credentials existed (misattributed "usage is out"
        // errors) and throwing NotLoggedInError for OAuth-only users.
        return await this.resolveCredentials(dual.oauthKey, {
          ...(opts?.forceRefresh ? { forceRefresh: true } : {}),
          ...(opts?.rejectedToken !== undefined ? { rejectedToken: opts.rejectedToken } : {}),
        });
      } catch (err) {
        // OAuth refresh token is dead and was wiped. Fall back to the API key if
        // the user also configured one. This is a billing switch (subscription →
        // metered key), so make it loud in the debug log rather than silent —
        // the user expects OAuth to stay active and should know a re-login is
        // needed to restore it.
        const fallbackKey = dualApiKey(this.data, dual);
        if (err instanceof NotLoggedInError && fallbackKey) {
          log(
            "WARN",
            "auth",
            `${dual.oauthLabel} credential is no longer valid — falling back to the ` +
              `${dual.apiKeyLabel}. ${dual.restoreHint}`,
          );
          return fallbackKey;
        }
        throw err;
      }
    }

    const creds = this.data[provider];
    if (!creds) {
      throw new NotLoggedInError(provider);
    }

    // A fleet lease is never refreshed here (that would rotate the controller's
    // grant and sign one side out) and never deleted: the controller renews it.
    if (isLeasedCredential(creds)) return await this.resolveLease(provider, creds, opts);

    // Static API-key providers have no refresh mechanism. The dual-auth OAuth
    // keys (`moonshot-oauth`, `xai-oauth`) are intentionally excluded from that
    // set — they refresh below.
    if (STATIC_API_KEY_PROVIDERS.has(provider)) {
      if (provider === "minimax" && !creds.baseUrl) return await this.withMiniMaxRegion(creds);
      return withXiaomiHost(provider, creds);
    }

    // Return if not expired (with a safety skew) and not force-refreshing
    if (!opts?.forceRefresh && Date.now() < creds.expiresAt - refreshThresholdMs(creds)) {
      return creds;
    }

    // Serialize concurrent refresh calls per provider to avoid races
    const existing = this.refreshLocks.get(provider);
    if (existing) return existing;

    const refreshPromise = withFileLock(this.filePath, async () => {
      // Always refresh against the latest complete file. A different app
      // session may have re-logged in this provider or changed another one
      // since this instance loaded its cached snapshot.
      const latest = await readAuthData(this.filePath);
      const latestCreds = latest[provider];
      if (!latestCreds) {
        this.data = latest;
        throw new NotLoggedInError(provider);
      }

      const credentialWasReplaced =
        latestCreds.accessToken !== creds.accessToken ||
        latestCreds.refreshToken !== creds.refreshToken ||
        latestCreds.expiresAt !== creds.expiresAt;
      // The caller named the token the provider rejected, and disk now holds a
      // different one: a sibling process already rotated this grant. Minting
      // another token here would invalidate the one that sibling is using and
      // keep the mutual-revocation loop going.
      const rotatedBySibling =
        opts?.rejectedToken !== undefined && latestCreds.accessToken !== opts.rejectedToken;
      if (
        credentialWasReplaced ||
        rotatedBySibling ||
        (!opts?.forceRefresh &&
          Date.now() < latestCreds.expiresAt - refreshThresholdMs(latestCreds))
      ) {
        // Another process refreshed or re-logged in while this session still
        // held the rejected token. Trust that replacement even for a forced
        // refresh; retrying the revoked OLD refresh token would delete the new
        // login that just landed on disk.
        if (rotatedBySibling && !credentialWasReplaced) {
          log(
            "INFO",
            "auth",
            `${provider} token was rotated by another EZ Coder process — adopting it instead of refreshing again`,
          );
        }
        this.data = latest;
        return latestCreds;
      }

      const refreshFn =
        provider === "anthropic"
          ? refreshAnthropicToken
          : provider === MOONSHOT_OAUTH_KEY
            ? refreshKimiToken
            : provider === XAI_OAUTH_KEY
              ? refreshXaiToken
              : provider === GEMINI_ANTIGRAVITY_KEY
                ? refreshAntigravityToken
                : refreshOpenAIToken;
      let refreshed: OAuthCredentials;
      try {
        refreshed = await refreshFn(latestCreds.refreshToken);
      } catch (err) {
        // Refresh token revoked / expired / invalid → the stored creds are
        // unusable. Delete only this provider from the latest snapshot so a
        // failed refresh can never erase another provider's concurrent login.
        const msg = err instanceof Error ? err.message : String(err);
        const isAuthFailure =
          /\((401|400)\)/.test(msg) ||
          /invalid_grant|invalid_token|invalid.*refresh/i.test(msg) ||
          /unauthorized/i.test(msg);
        if (isAuthFailure) {
          // Re-read before deleting. The refresh ran over the network while
          // the file lock can be broken by a waiter (5s wait vs 30s request);
          // a sibling may have refreshed with this grant or re-logged in
          // meanwhile, so the rejection only proves OUR token is dead.
          // Writing the pre-request snapshot back would erase their fresh
          // login and sign every window out.
          const current = await readAuthData(this.filePath);
          const currentCreds = current[provider];
          if (currentCreds && currentCreds.refreshToken !== latestCreds.refreshToken) {
            log(
              "WARN",
              "auth",
              `${provider} token refresh was rejected, but another gg process already saved a newer credential — adopting it instead of signing out`,
            );
            this.data = current;
            return currentCreds;
          }
          delete current[provider];
          this.data = current;
          await atomicWriteFile(this.filePath, JSON.stringify(current, null, 2));
          throw new NotLoggedInError(provider);
        }
        throw err;
      }
      if (!refreshed.accountId && latestCreds.accountId) {
        refreshed.accountId = latestCreds.accountId;
      }
      if (!refreshed.projectId && latestCreds.projectId) {
        refreshed.projectId = latestCreds.projectId;
      }
      if (!refreshed.baseUrl && latestCreds.baseUrl) {
        refreshed.baseUrl = latestCreds.baseUrl;
      }
      if (!refreshed.antigravityModels && latestCreds.antigravityModels) {
        refreshed.antigravityModels = latestCreds.antigravityModels;
      }
      latest[provider] = refreshed;
      this.data = latest;
      // Write atomically (we already hold the file lock).
      await atomicWriteFile(this.filePath, JSON.stringify(latest, null, 2));
      return refreshed;
    });

    this.refreshLocks.set(provider, refreshPromise);
    try {
      return await refreshPromise;
    } finally {
      this.refreshLocks.delete(provider);
      // The refresh path rewrites auth.json and updates `this.data` in step, so
      // re-stamp the snapshot: otherwise the next ensureFresh() sees its own
      // write as a foreign change and re-reads the file on every resolve.
      await this.rememberSnapshot();
    }
  }

  /**
   * Gemini: the Antigravity sign-in first (when the model's keys include it and
   * the account's catalogue lists the model), the AI Studio key otherwise or
   * while the sign-in is out of quota, dead, or not set up.
   */
  private async resolveGemini(
    provider: string,
    opts?: {
      forceRefresh?: boolean;
      storageKeys?: string[];
      rejectedToken?: string;
      model?: string;
    },
  ): Promise<OAuthCredentials> {
    if (opts?.forceRefresh) await this.ensureLoaded();
    else await this.ensureFresh();
    const model = opts?.model;
    let keys: string[] = (opts?.storageKeys ?? []).filter(
      (key) => key === GEMINI_ANTIGRAVITY_KEY || key === GEMINI_API_KEY,
    );
    if (provider === GEMINI_API_KEY) keys = [GEMINI_API_KEY];
    else if (keys.length === 0) keys = providerStorageKeys("gemini");
    // A model with no confirmed Antigravity id never reaches the sign-in.
    if (model && !ANTIGRAVITY_WIRE_MODELS[model]) {
      keys = keys.filter((key) => key !== GEMINI_ANTIGRAVITY_KEY);
    }
    if (!keys.some((key) => Boolean(this.data[key]))) await this.reloadLatest();

    const apiKey = (reason: string): OAuthCredentials | undefined => {
      const key = keys.includes(GEMINI_API_KEY) ? geminiApiKey(this.data) : undefined;
      if (key) log("WARN", "auth", `${reason} — using the Google AI Studio API key.`);
      return key;
    };

    if (keys.includes(GEMINI_ANTIGRAVITY_KEY) && this.data[GEMINI_ANTIGRAVITY_KEY]) {
      const exhaustedUntil = this.data[GEMINI_ANTIGRAVITY_KEY].usageExhaustedUntil ?? 0;
      if (Date.now() < exhaustedUntil) {
        const key = apiKey(
          `Google sign-in quota is used up until ${new Date(exhaustedUntil).toISOString()} ` +
            "(the sign-in resumes automatically)",
        );
        if (key) return key;
      }
      let creds: OAuthCredentials;
      try {
        creds = await this.resolveCredentials(GEMINI_ANTIGRAVITY_KEY, {
          ...(opts?.forceRefresh ? { forceRefresh: true } : {}),
          ...(opts?.rejectedToken !== undefined ? { rejectedToken: opts.rejectedToken } : {}),
        });
      } catch (err) {
        if (!(err instanceof NotLoggedInError)) throw err;
        const key = apiKey("Google sign-in is no longer valid; sign in again under Gemini");
        if (key) return key;
        throw new NotLoggedInError("gemini", "Google sign-in expired. Sign in again under Gemini.");
      }
      if (!creds.projectId || !creds.antigravityModels) {
        try {
          creds = await this.completeAntigravitySetup(creds);
        } catch (err) {
          log("WARN", "auth", "Google account setup failed", {
            reason: err instanceof Error ? err.message : String(err),
          });
          const key = apiKey("Google account setup couldn't finish");
          if (key) return key;
          throw new ProviderError(
            "gemini",
            "Couldn't finish Google account setup. Sign in again under Gemini.",
            { source: "auth", cause: err },
          );
        }
      }
      if (!model || antigravityCatalogueHas(creds.antigravityModels ?? [], model)) return creds;
      const key = apiKey(`${model} isn't in this Google account's Antigravity model list`);
      if (key) return key;
      // Sign-in-only models (Claude through Google) can't fall back to an AI Studio key.
      if (!keys.includes(GEMINI_API_KEY)) {
        throw new NotLoggedInError("gemini", `${model} isn't in this Google account's model list.`);
      }
      throw new GeminiModelNeedsApiKeyError(model);
    }

    const key = keys.includes(GEMINI_API_KEY) ? geminiApiKey(this.data) : undefined;
    if (key) return key;
    if (model && this.data[GEMINI_ANTIGRAVITY_KEY]) throw new GeminiModelNeedsApiKeyError(model);
    throw new NotLoggedInError("gemini");
  }

  private antigravitySetup?: Promise<OAuthCredentials>;

  /** Find the project and model list for a sign-in saved without them, once, and save them. */
  private completeAntigravitySetup(creds: OAuthCredentials): Promise<OAuthCredentials> {
    this.antigravitySetup ??= this.runAntigravitySetup(creds).finally(() => {
      this.antigravitySetup = undefined;
    });
    return this.antigravitySetup;
  }

  private async runAntigravitySetup(creds: OAuthCredentials): Promise<OAuthCredentials> {
    try {
      return await withFileLock(this.filePath, async () => {
        const latest = await readAuthData(this.filePath);
        const current = latest[GEMINI_ANTIGRAVITY_KEY];
        if (current?.projectId && current.antigravityModels) {
          this.data = latest;
          return current;
        }
        const account = await discoverAntigravityAccount(creds.accessToken);
        const updated: OAuthCredentials = {
          ...(current ?? creds),
          projectId: account.projectId,
          antigravityModels: account.models,
        };
        if (current) {
          latest[GEMINI_ANTIGRAVITY_KEY] = updated;
          await atomicWriteFile(this.filePath, JSON.stringify(latest, null, 2));
          log("INFO", "auth", "Saved the Google sign-in's project and model list");
        }
        this.data = latest;
        return updated;
      });
    } finally {
      await this.rememberSnapshot();
    }
  }

  /**
   * Serve a leased credential until it expires (or is rejected), picking up a
   * renewal the controller wrote to disk meanwhile; otherwise a plain-words
   * LeaseExpiredError. Never refreshes and never deletes.
   */
  private async resolveLease(
    provider: string,
    creds: OAuthCredentials,
    opts?: { forceRefresh?: boolean; rejectedToken?: string },
  ): Promise<OAuthCredentials> {
    const rejected = opts?.rejectedToken ?? (opts?.forceRefresh ? creds.accessToken : undefined);
    const usable = (c: OAuthCredentials) => Date.now() < c.expiresAt && c.accessToken !== rejected;
    if (usable(creds)) return creds;
    const latest = await readAuthData(this.filePath);
    const current = latest[provider];
    if (current && !isLeasedCredential(current)) {
      // Someone signed in on this machine itself: that login takes over as usual.
      this.data = latest;
      await this.rememberSnapshot();
      return await this.resolveCredentials(provider, opts);
    }
    if (current && usable(current)) {
      this.data = latest;
      await this.rememberSnapshot();
      return current;
    }
    throw new LeaseExpiredError(provider, current?.leasedFrom ?? creds.leasedFrom);
  }

  /**
   * Returns a valid access token, auto-refreshing if expired.
   * Throws if not logged in.
   */
  async resolveToken(provider: string): Promise<string> {
    const creds = await this.resolveCredentials(provider);
    return creds.accessToken;
  }
}

/** Read the latest complete auth snapshot while a caller holds the file lock. */
async function readAuthData(filePath: string): Promise<AuthData> {
  try {
    const content = await fs.readFile(filePath, "utf-8");
    return JSON.parse(content) as AuthData;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
}

/**
 * Atomic file write using temp file + rename pattern.
 * Prevents partial/corrupt data if the process crashes mid-write.
 */
async function atomicWriteFile(filePath: string, content: string): Promise<void> {
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${crypto.randomUUID().slice(0, 8)}.tmp`;
  try {
    await fs.writeFile(tmpPath, content, { encoding: "utf-8", mode: 0o600 });
    await fs.rename(tmpPath, filePath);
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => {});
    throw err;
  }
}

export class NotLoggedInError extends Error {
  provider: string;
  constructor(provider: string, message?: string) {
    super(message ?? `Not logged in to ${provider}. Run "ezcoder login" to authenticate.`);
    this.name = "NotLoggedInError";
    this.provider = provider;
  }
}

/** True for a fleet lease (see OAuthCredentials.leased). */
export function isLeasedCredential(creds: OAuthCredentials | undefined): boolean {
  return creds?.leased === true;
}

/** A fleet lease ran out (or was rejected); it is kept on file for the controller to renew. */
export class LeaseExpiredError extends NotLoggedInError {
  leasedFrom: string | undefined;
  constructor(provider: string, leasedFrom?: string) {
    const from = leasedFrom || "the controller";
    super(
      provider,
      `The ${provider} login leased from ${from} has expired. ${from} renews it when it next ` +
        `starts work on this machine (or run "ezcoder login" on this machine to give it its own login).`,
    );
    this.name = "LeaseExpiredError";
    this.leasedFrom = leasedFrom;
  }
}

/** A Gemini model the Google sign-in can't serve, with no AI Studio key stored. */
export class GeminiModelNeedsApiKeyError extends NotLoggedInError {
  model: string;
  constructor(model: string) {
    super(
      "gemini",
      `${geminiModelLabel(model)} isn't available through the Google sign-in. ` +
        "Add a Google AI Studio API key to use it.",
    );
    this.name = "GeminiModelNeedsApiKeyError";
    this.model = model;
  }
}

// model-registry imports this module, so the display name is derived, not looked up.
function geminiModelLabel(model: string): string {
  return model
    .split("-")
    .map((part) => (part ? part[0]!.toUpperCase() + part.slice(1) : part))
    .join(" ");
}
