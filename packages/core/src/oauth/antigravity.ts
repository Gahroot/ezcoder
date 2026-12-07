import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ANTIGRAVITY_BASE_URL, antigravityUserAgent } from "@prestyj/ai";
import { getAppPaths } from "../paths.js";
import { generatePKCE } from "./pkce.js";
import { oauthRequestSignal } from "./request-timeout.js";
import type { OAuthCredentials, OAuthLoginCallbacks } from "./types.js";

// ── Client constants ────────────────────────────────────────────────
// Antigravity's OAuth client is never shipped. A machine that wants this sign-in
// supplies it through the env vars or ~/.ezcoder/antigravity.json; without it
// the option is hidden. Never logged.
const CLIENT_ID_ENV = "EZCODER_ANTIGRAVITY_CLIENT_ID";
const CLIENT_SECRET_ENV = "EZCODER_ANTIGRAVITY_CLIENT_SECRET";
const CLIENT_FILE = "antigravity.json";
const AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const CALLBACK_PORT = 51121;
const CALLBACK_PATH = "/oauth-callback";
const REDIRECT_URI = `http://localhost:${CALLBACK_PORT}${CALLBACK_PATH}`;
const SCOPES = [
  "openid",
  "https://www.googleapis.com/auth/cloud-platform",
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/userinfo.profile",
  "https://www.googleapis.com/auth/cclog",
  "https://www.googleapis.com/auth/experimentsandconfigs",
].join(" ");
const SETUP_ENDPOINT = "https://cloudcode-pa.googleapis.com";
const SETUP_USER_AGENT = "google-api-nodejs-client/9.15.1";
const SETUP_API_CLIENT = "google-cloud-sdk vscode_cloudshelleditor/0.1";
const CALLBACK_TIMEOUT_MS = 5 * 60_000;
const MAX_PASTE_ATTEMPTS = 3;
const ONBOARD_ATTEMPTS = 5;
const ONBOARD_POLL_MS = 1_500;
const DEFAULT_EXPIRES_IN_S = 3_600;
// Antigravity's own project; the reference uses it only when Google onboards an account but gives it none.
export const ANTIGRAVITY_DEFAULT_PROJECT_ID = "rising-fact-p41fc";

/** What the user accepts by choosing this sign-in. Shown wherever it starts. */
export const ANTIGRAVITY_RISK_WARNING =
  "Uses Google Antigravity's sign-in. Google may restrict or suspend accounts that use it outside Antigravity. You accept that risk.";

/** Sign-in finished but Google's account setup (project lookup/onboarding) did not. */
export class AntigravitySetupError extends Error {
  constructor(reason: string) {
    super(`Google account setup failed: ${reason.replace(/\.+$/, "")}. Try signing in again.`);
    this.name = "AntigravitySetupError";
  }
}

/** Onboarding finished and Google still gave the account no project. */
export class AntigravityNoProjectError extends AntigravitySetupError {
  constructor(reason: string) {
    super(reason);
    this.name = "AntigravityNoProjectError";
  }
}

export interface AntigravityAccount {
  projectId: string;
  /** Wire model ids the account's catalogue lists. */
  models: string[];
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
}

export interface AntigravityClient {
  clientId: string;
  clientSecret: string;
}

/** This machine's Antigravity OAuth client: the env vars, else ~/.ezcoder/antigravity.json. */
export function antigravityClientCredentials(): AntigravityClient | undefined {
  const envId = process.env[CLIENT_ID_ENV]?.trim();
  const envSecret = process.env[CLIENT_SECRET_ENV]?.trim();
  if (envId && envSecret) return { clientId: envId, clientSecret: envSecret };
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(path.join(getAppPaths().agentDir, CLIENT_FILE), "utf8"));
  } catch {
    return undefined;
  }
  const file = (raw ?? {}) as { clientId?: unknown; clientSecret?: unknown };
  const clientId = typeof file.clientId === "string" ? file.clientId.trim() : "";
  const clientSecret = typeof file.clientSecret === "string" ? file.clientSecret.trim() : "";
  return clientId && clientSecret ? { clientId, clientSecret } : undefined;
}

/** Whether the Google (Antigravity) sign-in can be offered on this machine. */
export function isAntigravityConfigured(): boolean {
  return antigravityClientCredentials() !== undefined;
}

function clientCredentials(): AntigravityClient {
  const client = antigravityClientCredentials();
  if (!client) {
    throw new Error(
      `Google (Antigravity) sign-in isn't set up on this machine. Add ~/.ezcoder/${CLIENT_FILE} with clientId and clientSecret.`,
    );
  }
  return client;
}

export async function loginAntigravity(callbacks: OAuthLoginCallbacks): Promise<OAuthCredentials> {
  const { clientId } = clientCredentials();
  const { verifier, challenge } = await generatePKCE();
  const state = crypto.randomBytes(16).toString("hex");

  const url = new URL(AUTHORIZE_URL);
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("redirect_uri", REDIRECT_URI);
  url.searchParams.set("scope", SCOPES);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", state);
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");

  const code = await acquireAuthorizationCode(url.toString(), state, callbacks);
  const tokens = await postToken({
    grant_type: "authorization_code",
    code,
    redirect_uri: REDIRECT_URI,
    code_verifier: verifier,
  });
  if (!tokens.refresh_token) {
    throw new Error("Google did not return a refresh token. Sign in again.");
  }

  callbacks.onStatus("Setting up your Google account...");
  const account = await discoverAntigravityAccount(tokens.access_token!);
  return {
    ...toCredentials(tokens, tokens.refresh_token),
    baseUrl: ANTIGRAVITY_BASE_URL,
    projectId: account.projectId,
    antigravityModels: account.models,
  };
}

export async function refreshAntigravityToken(refreshToken: string): Promise<OAuthCredentials> {
  const tokens = await postToken({ grant_type: "refresh_token", refresh_token: refreshToken });
  return { ...toCredentials(tokens, refreshToken), baseUrl: ANTIGRAVITY_BASE_URL };
}

/** Find (or create) the account's Code Assist project, then read its model catalogue. */
export async function discoverAntigravityAccount(accessToken: string): Promise<AntigravityAccount> {
  let projectId: string;
  try {
    projectId = await discoverProject(accessToken);
  } catch (err) {
    // Only a finished onboarding with no project falls back; a failed call must not pin the shared project.
    if (!(err instanceof AntigravityNoProjectError)) throw err;
    const models = await fetchAntigravityModels(accessToken, ANTIGRAVITY_DEFAULT_PROJECT_ID).catch(
      () => [],
    );
    if (models.length === 0) throw err;
    return { projectId: ANTIGRAVITY_DEFAULT_PROJECT_ID, models };
  }
  const models = await fetchAntigravityModels(accessToken, projectId);
  return { projectId, models };
}

/** Wire model ids the account may call, from `fetchAvailableModels`. */
export async function fetchAntigravityModels(
  accessToken: string,
  projectId: string,
): Promise<string[]> {
  const response = await fetch(`${ANTIGRAVITY_BASE_URL}/v1internal:fetchAvailableModels`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      "User-Agent": antigravityUserAgent(),
    },
    body: JSON.stringify({ project: projectId }),
    signal: oauthRequestSignal(),
  });
  const body = await readJson(response);
  const models = isRecord(body) && isRecord(body.models) ? body.models : {};
  return Object.entries(models)
    .filter(([, raw]) => isRecord(raw) && raw.isInternal !== true)
    .map(([id]) => id);
}

function toCredentials(tokens: TokenResponse, fallbackRefresh: string): OAuthCredentials {
  const expiresIn =
    typeof tokens.expires_in === "number" && tokens.expires_in > 0
      ? tokens.expires_in
      : DEFAULT_EXPIRES_IN_S;
  return {
    accessToken: tokens.access_token!,
    refreshToken: tokens.refresh_token?.trim() || fallbackRefresh,
    expiresAt: Date.now() + expiresIn * 1000,
    expiresIn,
  };
}

async function postToken(params: Record<string, string>): Promise<TokenResponse> {
  const { clientId, clientSecret } = clientCredentials();
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
      "User-Agent": SETUP_USER_AGENT,
    },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, ...params }),
    signal: oauthRequestSignal(),
  });
  if (!response.ok) {
    // Google's token errors carry only an error code and description, never a token.
    const text = await response.text().catch(() => "");
    throw new Error(`Google token request failed (${response.status}): ${text}`);
  }
  const data = (await response.json()) as TokenResponse;
  if (typeof data.access_token !== "string" || !data.access_token) {
    throw new Error("Google returned no access token.");
  }
  return data;
}

function setupHeaders(accessToken: string): Record<string, string> {
  return {
    Authorization: `Bearer ${accessToken}`,
    "Content-Type": "application/json",
    "User-Agent": SETUP_USER_AGENT,
    "X-Goog-Api-Client": SETUP_API_CLIENT,
    "Client-Metadata": JSON.stringify(setupMetadata("IDE_UNSPECIFIED")),
  };
}

function setupMetadata(ideType: "ANTIGRAVITY" | "IDE_UNSPECIFIED"): Record<string, string> {
  return { ideType, platform: "PLATFORM_UNSPECIFIED", pluginType: "GEMINI" };
}

async function setupPost(accessToken: string, method: string, body: unknown): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(`${SETUP_ENDPOINT}/v1internal:${method}`, {
      method: "POST",
      headers: setupHeaders(accessToken),
      body: JSON.stringify(body),
      signal: oauthRequestSignal(),
    });
  } catch (err) {
    throw new AntigravitySetupError(err instanceof Error ? err.message : String(err));
  }
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new AntigravitySetupError(googleReason(text) ?? `HTTP ${response.status}`);
  }
  try {
    return await response.json();
  } catch {
    throw new AntigravitySetupError("Google returned an unreadable response");
  }
}

async function discoverProject(accessToken: string): Promise<string> {
  const loaded = await setupPost(accessToken, "loadCodeAssist", {
    metadata: setupMetadata("ANTIGRAVITY"),
  });
  const existing = projectIdOf(isRecord(loaded) ? loaded.cloudaicompanionProject : undefined);
  if (existing) return existing;

  const allowed = isRecord(loaded) && Array.isArray(loaded.allowedTiers) ? loaded.allowedTiers : [];
  const defaultTier = allowed.find(
    (tier): tier is { id: string } =>
      isRecord(tier) && tier.isDefault === true && typeof tier.id === "string" && !!tier.id.trim(),
  );
  const tierId = defaultTier?.id.trim() ?? "legacy-tier";

  for (let attempt = 1; attempt <= ONBOARD_ATTEMPTS; attempt++) {
    const op = await setupPost(accessToken, "onboardUser", {
      tierId,
      metadata: setupMetadata("ANTIGRAVITY"),
    });
    if (isRecord(op) && op.done === true) {
      const response = isRecord(op.response) ? op.response : {};
      const project = projectIdOf(response.cloudaicompanionProject);
      if (project) return project;
      const reasons = (
        isRecord(loaded) && Array.isArray(loaded.ineligibleTiers) ? loaded.ineligibleTiers : []
      )
        .map((tier) => (isRecord(tier) ? tier.reasonMessage : undefined))
        .filter((reason): reason is string => typeof reason === "string" && !!reason.trim());
      throw new AntigravityNoProjectError(
        reasons.length > 0 ? reasons.join(" ") : "Google gave this account no project",
      );
    }
    if (attempt < ONBOARD_ATTEMPTS) await new Promise((r) => setTimeout(r, ONBOARD_POLL_MS));
  }
  throw new AntigravityNoProjectError("Google did not finish setting up the account");
}

function projectIdOf(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (isRecord(value) && typeof value.id === "string" && value.id.trim()) return value.id.trim();
  return undefined;
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text().catch(() => "");
  if (!response.ok) {
    throw new Error(
      `Google model list failed (${response.status})${googleReason(text) ? `: ${googleReason(text)}` : ""}`,
    );
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error("Google returned an unreadable model list.");
  }
}

function googleReason(body: string): string | undefined {
  try {
    const parsed = JSON.parse(body) as unknown;
    const error = isRecord(parsed) ? parsed.error : undefined;
    const message = isRecord(error) ? error.message : undefined;
    return typeof message === "string" && message.trim() ? message.trim() : undefined;
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// ── Authorization code: loopback callback raced against a pasted URL ──

class FatalLoginError extends Error {}

function parseAuthorizationInput(input: string): { code?: string; state?: string } {
  const value = input.trim();
  if (!value) return {};
  try {
    const url = new URL(value);
    return {
      code: url.searchParams.get("code") ?? undefined,
      state: url.searchParams.get("state") ?? undefined,
    };
  } catch {
    // not a URL
  }
  if (value.includes("code=")) {
    const params = new URLSearchParams(value.replace(/^[^?]*\?/, ""));
    return {
      code: params.get("code") ?? undefined,
      state: params.get("state") ?? undefined,
    };
  }
  if (/\s/.test(value) || value.length < 10) return {};
  return { code: value };
}

async function acquireAuthorizationCode(
  authUrl: string,
  expectedState: string,
  callbacks: OAuthLoginCallbacks,
): Promise<string> {
  callbacks.onOpenUrl(authUrl);
  callbacks.onStatus("Waiting for browser callback...");
  const done = new AbortController();
  try {
    return await new Promise<string>((resolve, reject) => {
      let serverFailed = false;
      let pasteError: unknown;
      const failIfExhausted = (): void => {
        if (!serverFailed || pasteError === undefined) return;
        reject(
          pasteError instanceof Error
            ? pasteError
            : new Error("Could not obtain an authorization code."),
        );
      };
      listenForCallback(expectedState, done.signal).then(resolve, (err: unknown) => {
        if (err instanceof FatalLoginError) {
          reject(err);
          return;
        }
        serverFailed = true;
        failIfExhausted();
      });
      promptForCode(expectedState, callbacks, done.signal).then(resolve, (err: unknown) => {
        if (err instanceof FatalLoginError) {
          reject(err);
          return;
        }
        pasteError = err;
        failIfExhausted();
      });
    });
  } finally {
    done.abort();
  }
}

async function promptForCode(
  expectedState: string,
  callbacks: OAuthLoginCallbacks,
  signal: AbortSignal,
): Promise<string> {
  let message = "If the browser is on another machine (SSH/headless), paste the callback URL here:";
  for (let attempt = 0; attempt < MAX_PASTE_ATTEMPTS; attempt++) {
    if (signal.aborted) throw new Error("Authorization code already received.");
    const raw = await callbacks.onPromptCode(message, signal);
    if (signal.aborted) throw new Error("Authorization code already received.");
    const parsed = parseAuthorizationInput(raw);
    if (parsed.code && parsed.state && parsed.state !== expectedState) {
      throw new FatalLoginError("Google sign-in state did not match. Start the sign-in again.");
    }
    if (parsed.code) return parsed.code;
    message = "That didn't contain an authorization code. Paste the full callback URL:";
  }
  throw new Error("No authorization code found in input.");
}

function listenForCallback(expectedState: string, signal: AbortSignal): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    let receivedCode: string | null = null;
    let denied: string | null = null;
    const server = http.createServer((req, res) => {
      const url = new URL(req.url || "", "http://localhost");
      if (url.pathname !== CALLBACK_PATH) {
        res.statusCode = 404;
        res.end("Not found");
        return;
      }
      if (url.searchParams.get("state") !== expectedState) {
        res.statusCode = 400;
        res.end("State mismatch");
        return;
      }
      const error = url.searchParams.get("error");
      receivedCode = error ? null : url.searchParams.get("code");
      if (error || !receivedCode) denied = error ?? "no_code";
      res.writeHead(200, { "Content-Type": "text/html", Connection: "close" });
      res.end(
        receivedCode
          ? "<html><body><h1>Signed in</h1><p>You can close this tab.</p></body></html>"
          : "<html><body><h1>Sign-in did not finish</h1><p>Return to EZ Coder and try again.</p></body></html>",
      );
      server.close();
    });
    server.on("error", (err) => reject(err));
    server.listen(CALLBACK_PORT, "127.0.0.1");
    const timeout = setTimeout(() => {
      if (!receivedCode) server.close();
    }, CALLBACK_TIMEOUT_MS);
    timeout.unref();
    const onAbort = (): void => {
      server.close();
    };
    signal.addEventListener("abort", onAbort, { once: true });
    server.on("close", () => {
      clearTimeout(timeout);
      signal.removeEventListener("abort", onAbort);
      if (receivedCode) resolve(receivedCode);
      else if (denied) reject(new FatalLoginError("Google sign-in was cancelled or denied."));
      else reject(new Error("Server closed without receiving code"));
    });
  });
}
