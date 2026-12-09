import type http from "node:http";
import {
  GEMINI_ANTIGRAVITY_KEY,
  GEMINI_API_KEY,
  NotLoggedInError,
  XIAOMI_CREDITS_KEY,
  dualAuthProvider,
  loginAnthropic,
  loginOpenAI,
  loginKimi,
  loginXai,
  AUTH_PROVIDERS,
  type AuthMethod,
  log,
} from "@prestyj/core";
import type { OAuthCredentials, OAuthLoginCallbacks } from "@prestyj/core";
import type { ElicitResult } from "@modelcontextprotocol/client";
import type { AskUserResult } from "@prestyj/engine/internal/core/ask-user.js";
import { readBody, json } from "./http.js";
import { desktopGuidance } from "./desktop-guidance.js";
import { GeminiAcpError } from "@prestyj/engine/internal/core/antigravity/acp-client.js";
import {
  antigravityStatus,
  connectAntigravityAsked,
} from "@prestyj/engine/internal/core/antigravity/connect.js";
import {
  CatalogSyncError,
  openRouterCatalogStatus,
  resetOpenRouterCatalog,
  syncOpenRouterCatalog,
} from "@prestyj/engine/internal/core/openrouter-catalog-store.js";
import type { SessionRouteContext } from "./route-context.js";

export interface OAuthAttempt {
  id: string;
  provider: string;
  committing: boolean;
  pendingCode?: { resolve: (code: string) => void; reject: (error: Error) => void };
}

function releaseOAuthAttempt(ctx: SessionRouteContext, attempt: OAuthAttempt): boolean {
  if (ctx.oauthAttempt !== attempt) return false;
  ctx.oauthAttempt = null;
  ctx.oauthInFlightProviders.delete(attempt.provider);
  return true;
}

export function cancelAnthropicOAuth(ctx: SessionRouteContext, attemptId?: string): void {
  const attempt = ctx.oauthAttempt;
  if (!attempt || attempt.provider !== "anthropic" || attempt.committing) return;
  if (attemptId !== undefined && attempt.id !== attemptId) return;
  // Release immediately, before the abandoned attempt's rejection unwinds.
  // Its completion/finally must not mutate the retry's state or provider lock.
  releaseOAuthAttempt(ctx, attempt);
  attempt.pendingCode?.reject(new Error("Login cancelled"));
  attempt.pendingCode = undefined;
}

export function handleAuthRoutes(
  ctx: SessionRouteContext,
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: string,
  method: string,
): boolean {
  // ── Provider auth (login) ───────────────────────────────
  if (method === "GET" && url === "/auth/status") {
    void ctx.authStatusPayload().then((payload) => json(res, 200, payload));
    return true;
  }

  if (method === "GET" && url === "/providers/antigravity/status") {
    void antigravityStatus(ctx.auth).then((status) => json(res, 200, status));
    return true;
  }

  // ── OpenRouter catalog sync (the key's endpoint lists its own models) ──
  if (url === "/providers/openrouter/catalog" && (method === "GET" || method === "DELETE")) {
    const run = method === "GET" ? openRouterCatalogStatus : resetOpenRouterCatalog;
    void run(ctx.auth)
      .then((status) => {
        if (method === "DELETE") ctx.broadcastAll("models_change", {});
        json(res, 200, status);
      })
      .catch((err: unknown) => {
        ctx.broadcastError("error", "openrouter catalog failed", err);
        json(res, 500, { error: "Couldn't read the OpenRouter model list — see the sidecar log." });
      });
    return true;
  }

  if (method === "POST" && url === "/providers/openrouter/sync") {
    void syncOpenRouterCatalog(ctx.auth)
      .then((result) => {
        ctx.broadcastAll("models_change", {});
        json(res, 200, result);
      })
      .catch((err: unknown) => {
        if (err instanceof CatalogSyncError) {
          json(res, 400, { error: err.message });
          return;
        }
        ctx.broadcastError("error", "openrouter catalog sync failed", err);
        json(res, 500, { error: "Model sync failed — see the sidecar log." });
      });
    return true;
  }

  if (method === "POST" && url === "/auth/apikey") {
    void readBody(req, res).then(async (raw) => {
      if (raw === null) return;
      let provider = "";
      let key: string;
      let variant: string | undefined;
      try {
        const body = JSON.parse(raw) as { provider?: string; key?: string; variant?: string };
        provider = body.provider ?? "";
        key = (body.key ?? "").trim();
        variant = body.variant;
      } catch {
        json(res, 400, { error: "invalid JSON body" });
        return;
      }
      const meta = AUTH_PROVIDERS.find((p) => p.value === provider);
      if (!meta || !meta.methods.includes("apikey")) {
        json(res, 400, { error: "provider does not support API key auth" });
        return;
      }
      if (!key) {
        json(res, 400, { error: "API key is required" });
        return;
      }
      // Providers with multiple API-key variants (currently only Xiaomi: Token
      // Plan vs. API Credits) store under the chosen variant's key/baseUrl,
      // defaulting to the first variant. Single-variant providers fall back to
      // the legacy provider-id storage key + flat apiKeyBaseUrl.
      const chosenVariant =
        meta.apiKeyVariants?.find((v) => v.key === variant) ?? meta.apiKeyVariants?.[0];
      const storageKey = chosenVariant?.key ?? provider;
      const baseUrl = chosenVariant?.baseUrl ?? meta.apiKeyBaseUrl;
      const creds: OAuthCredentials = {
        accessToken: key,
        refreshToken: "",
        expiresAt: Date.now() + 365 * 24 * 60 * 60 * 1000 * 100, // ~100y
        ...(baseUrl ? { baseUrl } : {}),
      };
      await ctx.auth.setCredentials(storageKey, creds);
      // auth.json is shared by every window, so this is a global change:
      // close their login modals and refresh their provider lists too.
      ctx.broadcastAll("auth_done", { provider });
      // `auth_done` means "a login succeeded" (modals close on it).
      // `auth_change` means "auth.json changed" — which a DISCONNECT also is,
      // so connection state has one signal that covers both directions.
      ctx.broadcastAll("auth_change", { provider });
      // A newly connected provider unlocks its models. `/models` filters on
      // who is logged in, so every window's picker is now stale — without
      // this the new models don't appear until the session is reopened.
      ctx.broadcastAll("models_change", {});
      json(res, 200, { ok: true });
    });
    return true;
  }

  if (method === "POST" && url === "/auth/oauth/start") {
    void readBody(req, res).then((raw) => {
      if (raw === null) return;
      let provider: string;
      let attemptId: string;
      try {
        const body = JSON.parse(raw) as { provider?: string; attemptId?: string };
        provider = body.provider ?? "";
        if (typeof body.attemptId !== "string" || !body.attemptId) throw new Error();
        attemptId = body.attemptId;
      } catch {
        json(res, 400, { error: "invalid JSON body" });
        return;
      }
      const meta = AUTH_PROVIDERS.find((p) => p.value === provider);
      if (!meta || !meta.methods.includes("oauth")) {
        json(res, 400, { error: "provider does not support OAuth" });
        return;
      }
      if (ctx.oauthAttempt) {
        json(res, 409, { error: "a login is already in progress" });
        return;
      }
      // A login writes the shared ~/.ezcoder/auth.json, so two windows racing the
      // same provider means two browser tabs and two token exchanges whose
      // writes clobber each other. The per-session flag above cannot see
      // that — guard the provider daemon-wide as well.
      if (ctx.oauthInFlightProviders.has(provider)) {
        json(res, 409, {
          error: `a ${meta.label} login is already in progress in another window`,
        });
        return;
      }
      const attempt: OAuthAttempt = { id: attemptId, provider, committing: false };
      ctx.oauthAttempt = attempt;
      ctx.oauthInFlightProviders.add(provider);
      json(res, 202, { accepted: true });
      const isCurrent = (): boolean => ctx.oauthAttempt === attempt;
      const publish = (type: string, data: Record<string, string>): void => {
        if (isCurrent()) ctx.broadcast(type, { ...data, provider, attemptId });
      };
      const cb: OAuthLoginCallbacks = {
        onOpenUrl: (url) => publish("auth_url", { url }),
        onStatus: (message) => publish("auth_status", { message }),
        onPromptCode: (message) =>
          new Promise<string>((resolve, reject) => {
            if (!isCurrent()) {
              reject(new Error("Login cancelled"));
              return;
            }
            attempt.pendingCode = { resolve, reject };
            publish("auth_need_code", { message });
          }),
      };
      void (async () => {
        try {
          if (provider === "antigravity") {
            // agy holds the Google login; EZ Coder records the connection only
            // if this attempt is still the current one when agy answers.
            let ready = false;
            await connectAntigravityAsked(
              {
                setAntigravityLogin: async () => {
                  ready = true;
                },
              },
              {
                cwd: ctx.cwd,
                onSignIn: () =>
                  publish("auth_status", {
                    message: "agy is opening Google sign-in in your browser…",
                  }),
              },
            );
            if (!isCurrent() || !ready) return;
            attempt.committing = true;
            await ctx.auth.setAntigravityLogin();
            ctx.broadcastAll("auth_done", { provider, attemptId });
            ctx.broadcastAll("auth_change", { provider });
            ctx.broadcastAll("models_change", {});
            return;
          }
          let creds: OAuthCredentials;
          let storageKey = provider;
          if (provider === "anthropic") creds = await loginAnthropic(cb);
          else if (provider === "openai") creds = await loginOpenAI(cb);
          else if (provider === "moonshot" || provider === "xai") {
            // Subscription OAuth (Kimi plan / SuperGrok-X Premium) stores under
            // a distinct key so it can coexist with the provider's API key.
            const dual = dualAuthProvider(provider);
            if (!dual) throw new Error(`No subscription storage key for ${provider}`);
            creds = provider === "moonshot" ? await loginKimi(cb) : await loginXai(cb);
            storageKey = dual.oauthKey;
          } else {
            throw new Error(`OAuth not implemented for ${provider}`);
          }
          if (!isCurrent()) return;
          attempt.committing = true;
          await ctx.auth.setCredentials(storageKey, creds);
          // Terminal outcome of a GLOBAL change: every window's login modal
          // should close and its provider list refresh, not just the one
          // that started the flow.
          ctx.broadcastAll("auth_done", { provider, attemptId });
          ctx.broadcastAll("auth_change", { provider });
          // The OAuth provider's models just became selectable everywhere.
          ctx.broadcastAll("models_change", {});
        } catch (err) {
          if (!isCurrent()) return;
          // Deliberately session-scoped: this is the outcome of ONE window's
          // attempt. Another window that never pressed Connect has nothing to
          // show an error about, and its modal correctly still offers login.
          const message = err instanceof Error ? err.message : String(err);
          log("WARN", "auth", "sign-in failed", {
            provider,
            message,
            ...(err instanceof Error && err.stack ? { stack: err.stack } : {}),
          });
          // Shown inside the sign-in dialog: "not logged in" there means the sign-in didn't take.
          publish("auth_error", {
            message:
              err instanceof NotLoggedInError
                ? `${meta.label} sign-in didn't finish. Try again.`
                : err instanceof GeminiAcpError
                  ? message
                  : desktopGuidance(message),
          });
        } finally {
          releaseOAuthAttempt(ctx, attempt);
        }
      })();
    });
    return true;
  }

  if (method === "POST" && url === "/auth/oauth/code") {
    void readBody(req, res).then((raw) => {
      if (raw === null) return;
      let body: { code?: string; attemptId: string; cancel?: boolean };
      try {
        body = JSON.parse(raw) as typeof body;
        if (typeof body.attemptId !== "string" || !body.attemptId) throw new Error();
      } catch {
        json(res, 400, { error: "invalid JSON body" });
        return;
      }
      if (body.cancel === true) {
        cancelAnthropicOAuth(ctx, body.attemptId);
        json(res, 200, { ok: true });
        return;
      }
      const attempt = ctx.oauthAttempt;
      if (!attempt || attempt.id !== body.attemptId || !attempt.pendingCode) {
        json(res, 409, { error: "no login is awaiting a code for this attempt" });
        return;
      }
      if (typeof body.code !== "string" || !body.code.trim()) {
        json(res, 400, { error: "login code is required" });
        return;
      }
      const pending = attempt.pendingCode;
      attempt.pendingCode = undefined;
      pending.resolve(body.code.trim());
      json(res, 200, { ok: true });
    });
    return true;
  }

  if (method === "POST" && url.startsWith("/mcp/elicit/")) {
    const id = decodeURIComponent(url.slice("/mcp/elicit/".length));
    void readBody(req, res).then((raw) => {
      if (raw === null) return;
      let result: ElicitResult;
      try {
        const parsed = JSON.parse(raw) as {
          action?: string;
          content?: Record<string, unknown>;
        };
        if (
          parsed.action !== "accept" &&
          parsed.action !== "decline" &&
          parsed.action !== "cancel"
        ) {
          json(res, 400, { error: "action must be accept, decline, or cancel" });
          return;
        }
        result =
          parsed.action === "accept"
            ? ({ action: "accept", content: parsed.content ?? {} } as ElicitResult)
            : { action: parsed.action };
      } catch {
        json(res, 400, { error: "invalid JSON body" });
        return;
      }
      // Unknown id means it already timed out or was cancelled by an abort —
      // the tool call has moved on, so the answer has nowhere to go.
      if (!ctx.elicitations.settle(id, result)) {
        json(res, 409, { error: "no elicitation is awaiting a response" });
        return;
      }
      json(res, 200, { ok: true });
    });
    return true;
  }

  // Answer (or dismiss) an `ask_user` question band. The turn is blocked on
  // this, so both paths must land: "answer" carries the picked values,
  // "cancel" releases the tool call with no answer.
  if (method === "POST" && url.startsWith("/ask/")) {
    const id = decodeURIComponent(url.slice("/ask/".length));
    void readBody(req, res).then((raw) => {
      if (raw === null) return;
      let result: AskUserResult;
      try {
        const parsed = JSON.parse(raw) as {
          action?: string;
          answers?: Record<string, unknown>;
        };
        if (parsed.action !== "answer" && parsed.action !== "cancel") {
          json(res, 400, { error: "action must be answer or cancel" });
          return;
        }
        if (parsed.action === "cancel") {
          result = { action: "cancel" };
        } else {
          // Only strings and string arrays are answers; anything else is a
          // malformed client, not a value to hand the model.
          const answers: Record<string, string | string[]> = {};
          for (const [key, value] of Object.entries(parsed.answers ?? {})) {
            if (typeof value === "string") answers[key] = value;
            else if (Array.isArray(value) && value.every((v) => typeof v === "string")) {
              answers[key] = value as string[];
            }
          }
          result = { action: "answer", answers };
        }
      } catch {
        json(res, 400, { error: "invalid JSON body" });
        return;
      }
      if (!ctx.asks.settle(id, result)) {
        json(res, 409, { error: "no question is awaiting an answer" });
        return;
      }
      json(res, 200, { ok: true });
      if (result.action === "answer") {
        // Retain the acknowledgement in the session stream, including for a
        // preview frame that reloads and replays this question and its answer.
        ctx.broadcast("ask_user_answered", { id, answers: result.answers, by: "user" });
        void ctx.trophies.count("questionsAnswered", ctx.sessionId);
      }
    });
    return true;
  }

  if (method === "POST" && url === "/auth/logout") {
    void readBody(req, res).then(async (raw) => {
      if (raw === null) return;
      let provider: string;
      let logoutMethod: AuthMethod | undefined;
      try {
        const body = JSON.parse(raw) as { provider?: string; method?: string };
        provider = body.provider ?? "";
        logoutMethod =
          body.method === "oauth" || body.method === "apikey" ? body.method : undefined;
      } catch {
        json(res, 400, { error: "invalid JSON body" });
        return;
      }
      if (provider === "gemini") {
        // Gemini is key-only; the retired Google sign-in is cleared with it, never read.
        // The older legacy `gemini` entry is never touched.
        await ctx.auth.clearCredentials(GEMINI_ANTIGRAVITY_KEY);
        await ctx.auth.clearCredentials(GEMINI_API_KEY);
        ctx.broadcastAll("auth_change", { provider });
        ctx.broadcastAll("models_change", {});
        json(res, 200, { ok: true });
        return;
      }
      const dual = dualAuthProvider(provider);
      // A dual-auth provider can be disconnected one method at a time: dropping
      // a spent API key should not sign the user out of their subscription, and
      // vice versa. Omitting `method` still clears everything (the plain
      // "Disconnect" action).
      if (logoutMethod !== "apikey") {
        await ctx.auth.clearCredentials(dual ? dual.oauthKey : provider);
      }
      if (logoutMethod !== "oauth") {
        await ctx.auth.clearCredentials(provider);
        // Xiaomi's API Credits credential lives under a distinct key — clear it
        // too so "disconnect" fully removes both the Token Plan and Credits keys.
        if (provider === "xiaomi") await ctx.auth.clearCredentials(XIAOMI_CREDITS_KEY);
      }
      ctx.broadcast("auth_done", { provider });
      json(res, 200, { ok: true });
    });
    return true;
  }

  return false;
}
