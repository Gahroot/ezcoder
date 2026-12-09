import { useEffect, useRef, useState } from "react";
import { theme } from "./theme";
import { Modal } from "./Modal";
import { ModalDismissButton } from "./modal-embed";
import { Badge } from "./Badge";
import {
  openUrl,
  authApiKey,
  authOAuthStart,
  authOAuthCode,
  authOAuthCancel,
  authLogout,
  authSetBaseUrl,
  openRouterCatalog,
  antigravityStatus,
  type AntigravityStatus,
  subscribe,
  type AuthProvider,
  type AuthMethod,
  type SidecarEvent,
} from "./agent";

function defaultVariantKey(provider: AuthProvider): string | undefined {
  return provider.apiKeyVariants?.[0]?.key;
}

/** "in 3h" / "in 12m" — how long OAuth stays sidelined, not an absolute stamp. */
function untilLabel(epochMs: number): string {
  const mins = Math.max(1, Math.round((epochMs - Date.now()) / 60_000));
  if (mins < 60) return `${mins}m`;
  return `${Math.round(mins / 60)}h`;
}

const LINK_STYLE: React.CSSProperties = {
  color: theme.accent,
  padding: 0,
  font: "inherit",
  border: "none",
  background: "none",
  cursor: "pointer",
  textDecoration: "underline",
};

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

interface Props {
  provider: AuthProvider;
  onClose: () => void;
  /** Called after a successful connect/disconnect so the list can refresh. */
  onChanged: () => void;
  /** Hugging Face only: opens the search-and-pull modal for local models. */
  onOpenHfPull?: () => void;
}

/**
 * Per-provider login modal. Adapts to the provider's supported methods: a
 * method picker when both OAuth and API key are available, an API-key input,
 * or the interactive OAuth flow (opens the browser, collects a pasted code when
 * the provider needs one). Mirrors `ezcoder login`.
 */
export function ProviderLoginModal({
  provider,
  onClose,
  onChanged,
  onOpenHfPull,
}: Props): React.ReactElement {
  const single = provider.methods.length === 1 ? provider.methods[0] : null;
  const [method, setMethod] = useState<AuthMethod | null>(single);
  const [apiKey, setApiKey] = useState("");
  const [variantKey, setVariantKey] = useState<string | undefined>(() =>
    defaultVariantKey(provider),
  );
  const [code, setCode] = useState("");
  const [needCode, setNeedCode] = useState(false);
  const [codePrompt, setCodePrompt] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const oauth = useRef<{ id: string; started: Promise<void>; dismissing: boolean } | null>(null);
  const [baseUrl, setBaseUrl] = useState(provider.currentBaseUrl ?? "");
  // Only OpenRouter syncs a catalog today; `null` = not checked yet.
  const syncsCatalog = provider.allowCustomBaseUrl === true && provider.value === "openrouter";

  // Antigravity runs through agy, which only the sidecar can see on PATH.
  const isAgy = provider.value === "antigravity";
  const [agy, setAgy] = useState<AntigravityStatus | null>(null);
  useEffect(() => {
    if (!isAgy) return;
    let cancelled = false;
    void antigravityStatus()
      .then((s) => {
        if (!cancelled) setAgy(s);
      })
      .catch(() => {
        // Connect still reports a missing agy itself.
      });
    return () => {
      cancelled = true;
    };
  }, [isAgy, provider.connected]);
  const agyBlocked = isAgy && (agy?.installed === false || Boolean(agy?.suspended));
  const agyProblem = !isAgy
    ? null
    : agy?.suspended
      ? agy.suspended
      : agy?.installed === false
        ? "agy isn't installed. Install the Antigravity CLI, make sure `agy` is on your PATH, then reopen this dialog."
        : null;
  const [catalog, setCatalog] = useState<{ synced: boolean; count: number } | null>(null);
  const [syncing, setSyncing] = useState(false);

  useEffect(() => {
    if (!syncsCatalog || !provider.connected) return;
    let cancelled = false;
    void openRouterCatalog("status")
      .then((s) => {
        if (!cancelled) setCatalog(s);
      })
      .catch(() => {
        // The note simply stays hidden; Sync still works.
      });
    return () => {
      cancelled = true;
    };
  }, [syncsCatalog, provider.connected]);

  // Listen for OAuth progress events while this modal is open.
  useEffect(() => {
    const unsub = subscribe((e: SidecarEvent) => {
      const d = e.data as Record<string, unknown>;
      const attempt = oauth.current;
      const matchesAttempt = attempt && !attempt.dismissing && d.attemptId === attempt.id;
      switch (e.type) {
        case "auth_url":
          if (!matchesAttempt) break;
          setStatus("Opening your browser to continue…");
          void openUrl(String(d.url ?? ""));
          break;
        case "auth_status":
          if (!matchesAttempt) break;
          setStatus(String(d.message ?? ""));
          break;
        case "auth_need_code":
          if (!matchesAttempt) break;
          setNeedCode(true);
          setCodePrompt(String(d.message ?? "Paste the code from the browser:"));
          setStatus(null);
          break;
        case "auth_done":
          if (d.provider === provider.value && (!attempt || matchesAttempt)) {
            oauth.current = null;
            setBusy(false);
            onChanged();
            onClose();
          }
          break;
        case "auth_error":
          if (d.provider === provider.value && matchesAttempt) {
            oauth.current = null;
            setBusy(false);
            setNeedCode(false);
            setError(String(d.message ?? "Login failed"));
            setStatus(null);
          }
          break;
      }
    });
    return () => unsub();
  }, [provider.value, onChanged, onClose]);

  async function submitApiKey(): Promise<void> {
    if (!apiKey.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await authApiKey(
        provider.value,
        apiKey.trim(),
        variantKey,
        provider.allowCustomBaseUrl ? baseUrl.trim() : undefined,
      );
      onChanged();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  async function saveBaseUrl(): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await authSetBaseUrl(provider.value, baseUrl);
      // A synced list describes the old endpoint; fall back until re-synced.
      if (catalog?.synced) setCatalog(await openRouterCatalog("reset"));
      setStatus(
        syncsCatalog
          ? "Base URL saved. Sync models to list what this endpoint serves."
          : "Base URL saved.",
      );
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function syncModels(reset = false): Promise<void> {
    if (syncing) return;
    setSyncing(true);
    setError(null);
    setStatus(null);
    try {
      const result = await openRouterCatalog(reset ? "reset" : "sync");
      setCatalog(result);
      setStatus(
        reset
          ? "Using the built-in model list."
          : `Synced ${result.count} model${result.count === 1 ? "" : "s"} from ${hostOf(result.baseUrl)}` +
              (result.skipped ? ` (${result.skipped} without tool calling left out).` : "."),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSyncing(false);
    }
  }

  async function startOAuth(): Promise<void> {
    if (busy || oauth.current) return;
    setBusy(true);
    setError(null);
    setCode("");
    setStatus("Starting login…");
    const id = crypto.randomUUID();
    const attempt = { id, started: authOAuthStart(provider.value, id), dismissing: false };
    oauth.current = attempt;
    try {
      await attempt.started;
    } catch (e) {
      if (oauth.current !== attempt || attempt.dismissing) return;
      oauth.current = null;
      setError(e instanceof Error ? e.message : String(e));
      setStatus(null);
      setBusy(false);
    }
  }

  async function submitCode(): Promise<void> {
    const attempt = oauth.current;
    if (!code.trim() || !attempt || attempt.dismissing) return;
    setStatus("Verifying…");
    setNeedCode(false);
    try {
      await authOAuthCode(attempt.id, code.trim());
    } catch (e) {
      if (oauth.current !== attempt || attempt.dismissing) return;
      setNeedCode(true);
      setStatus(null);
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function dismiss(): Promise<void> {
    const attempt = oauth.current;
    if (provider.value !== "anthropic" || !attempt) {
      onClose();
      return;
    }
    if (attempt.dismissing) return;
    attempt.dismissing = true;
    try {
      // If the user closes before start returns, order cancel after start so
      // the request cannot leave an orphaned prompt behind.
      await attempt.started.catch(() => {});
      await authOAuthCancel(attempt.id);
      oauth.current = null;
      onClose();
    } catch (e) {
      attempt.dismissing = false;
      setError(`Couldn't cancel login: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // `method` omitted disconnects the provider entirely; passing one drops just
  // that credential, so a spent API key can go without signing out of the
  // subscription (and vice versa).
  async function disconnect(scope?: AuthMethod): Promise<void> {
    if (busy) return;
    setBusy(true);
    try {
      await authLogout(provider.value, scope);
      onChanged();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  const apiKeyLabel = provider.apiKeyLabel ?? provider.label;
  const baseUrlChanged =
    provider.allowCustomBaseUrl === true &&
    baseUrl.trim().replace(/\/+$/, "") !== (provider.currentBaseUrl ?? "");
  // A connected key can move to another endpoint without being pasted again.
  const savesBaseUrlOnly = provider.connected && !apiKey.trim() && baseUrlChanged;
  const connectedMethods = provider.connectedMethods ?? [];
  const guidance = provider.methodGuidance ?? [];
  const keyGuidance = single ? guidance.find((g) => g.method === "apikey") : undefined;

  return (
    <Modal title={`Connect ${provider.label}`} onClose={() => void dismiss()}>
      <div className="login-modal-desc">{provider.description}</div>

      {/* Method picker — only when the provider supports both. Each option spells
          out what it bills against and when to pick it, because the choice is not
          cosmetic: subscription vs. metered credits. Both can be connected at
          once, so each card also shows its own state and its own disconnect. */}
      {!single && !method && (
        <>
          {provider.oauthExhaustedUntil !== undefined && (
            <div className="login-status" style={{ color: theme.warning, marginTop: 0 }}>
              {`Subscription usage is out for ~${untilLabel(provider.oauthExhaustedUntil)} — requests are using the ${apiKeyLabel} API key until it resets.`}
            </div>
          )}
          <div className="login-method-list">
            {(guidance.length > 0
              ? guidance
              : provider.methods.map((m) => ({
                  method: m,
                  label: m === "oauth" ? "Sign in" : `${apiKeyLabel} API key`,
                  billing: "",
                  when: "",
                  requires: undefined as string | undefined,
                }))
            ).map((g) => {
              const isConnected = connectedMethods.includes(g.method);
              const isActive = provider.activeMethod === g.method;
              return (
                <div key={g.method} className="login-method-card">
                  <div className="login-method-card-head">
                    <span className="login-method-card-title">{g.label}</span>
                    {isConnected && (
                      <Badge color={isActive ? theme.success : theme.textDim}>
                        {isActive ? "In use" : "Standby"}
                      </Badge>
                    )}
                  </div>
                  {g.billing && <div className="login-method-card-line">{g.billing}</div>}
                  {g.when && <div className="login-method-card-line">{g.when}</div>}
                  {g.requires && (
                    <div className="login-method-card-note">{`Needs: ${g.requires}`}</div>
                  )}
                  <div className="login-method-card-actions">
                    <button
                      className={"modal-btn" + (isConnected ? "" : " primary")}
                      onClick={() => setMethod(g.method)}
                    >
                      {isConnected ? "Replace" : "Connect"}
                    </button>
                    {isConnected && (
                      <button
                        className="modal-btn"
                        style={{ color: theme.error }}
                        disabled={busy}
                        onClick={() => void disconnect(g.method)}
                      >
                        Disconnect
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
          {provider.priorityNote && (
            <div className="login-method-note">{provider.priorityNote}</div>
          )}
        </>
      )}

      {/* API key entry. */}
      {method === "apikey" && (
        <>
          {provider.apiKeyVariants && provider.apiKeyVariants.length > 1 && (
            <>
              <div className="modal-label" style={{ color: theme.textMuted }}>
                Endpoint
              </div>
              <div className="login-method-row">
                {provider.apiKeyVariants.map((v) => (
                  <button
                    key={v.key}
                    className={"modal-btn" + (variantKey === v.key ? " primary" : "")}
                    onClick={() => setVariantKey(v.key)}
                  >
                    {v.label}
                  </button>
                ))}
              </div>
            </>
          )}
          <div className="modal-label" style={{ color: theme.textMuted }}>
            {apiKeyLabel} API key
          </div>
          {keyGuidance?.when && (
            <div className="login-method-note">
              {keyGuidance.billing} {keyGuidance.when}
            </div>
          )}
          <input
            className="modal-input"
            style={{ color: theme.text, background: theme.inputBackground }}
            value={apiKey}
            type="password"
            placeholder="Paste your API key"
            autoFocus
            onChange={(e) => setApiKey(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void submitApiKey();
            }}
          />
          {provider.allowCustomBaseUrl && (
            <>
              <div className="modal-label" style={{ color: theme.textMuted }}>
                API base URL (optional)
              </div>
              <input
                className="modal-input"
                style={{ color: theme.text, background: theme.inputBackground }}
                value={baseUrl}
                aria-label="API base URL"
                inputMode="url"
                placeholder={provider.defaultBaseUrl ?? "https://"}
                onChange={(e) => setBaseUrl(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== "Enter") return;
                  if (savesBaseUrlOnly) void saveBaseUrl();
                  else void submitApiKey();
                }}
              />
            </>
          )}
          {syncsCatalog && provider.connected && (
            <div className="login-method-note">
              {catalog?.synced
                ? `Model list synced from the endpoint (${catalog.count}).`
                : "Using the built-in model list."}{" "}
              <button
                className="link-btn"
                style={LINK_STYLE}
                disabled={syncing || busy}
                onClick={() => void syncModels()}
              >
                {syncing ? "Syncing\u2026" : "Sync models"}
              </button>
              {catalog?.synced && !syncing && (
                <>
                  {" · "}
                  <button
                    className="link-btn"
                    style={LINK_STYLE}
                    onClick={() => void syncModels(true)}
                  >
                    Use built-in list
                  </button>
                </>
              )}
            </div>
          )}
        </>
      )}

      {/* OAuth flow. */}
      {method === "oauth" && (
        <>
          {!busy && !status && (
            <div className="login-modal-desc">
              {isAgy
                ? "EZ Coder connects to agy, Google's own CLI. If agy isn't signed in, it opens Google sign-in in your browser."
                : `You'll be sent to ${provider.label} in your browser to authorize access.`}
            </div>
          )}
          {agyProblem && (
            <div className="login-status" style={{ color: theme.warning }}>
              {agyProblem}
            </div>
          )}
          {needCode && (
            <>
              <div className="modal-label" style={{ color: theme.textMuted }}>
                {codePrompt}
              </div>
              <input
                className="modal-input"
                style={{ color: theme.text, background: theme.inputBackground }}
                value={code}
                placeholder="Paste the code"
                autoFocus
                onChange={(e) => setCode(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void submitCode();
                }}
              />
            </>
          )}
        </>
      )}

      {status && (
        <div className="login-status" style={{ color: theme.textMuted }}>
          {status}
        </div>
      )}
      {error && (
        <div className="login-status" style={{ color: theme.error }}>
          {error}
        </div>
      )}

      {/* Hugging Face is the one provider with a local twin: same Hub, run on
          your machine via Ollama instead of the hosted router. Offer it here so
          people who came looking for open weights find the download path. */}
      {onOpenHfPull && (
        <div className="login-method-note">
          Want to run a model locally instead?{" "}
          <button className="link-btn" style={LINK_STYLE} onClick={onOpenHfPull}>
            Search Hugging Face and download with Ollama
          </button>
        </div>
      )}

      <div className="modal-actions">
        {provider.connected && (
          <button
            className="modal-btn"
            style={{ color: theme.error, marginRight: "auto" }}
            disabled={busy}
            onClick={() => void disconnect()}
          >
            {/* Dual-auth providers get per-method disconnects in the picker cards;
                this one is the blunt "remove everything" action, so say so when
                there are two credentials to remove. */}
            {connectedMethods.length > 1 ? "Disconnect both" : "Disconnect"}
          </button>
        )}
        {/* Picking a method is not a one-way door — let the user back out to the
            comparison instead of closing and reopening the modal. */}
        {!single && method && !busy && !needCode && (
          <button className="modal-btn" onClick={() => setMethod(null)}>
            Back
          </button>
        )}
        <ModalDismissButton onClick={() => void dismiss()}>
          {needCode || busy ? "Cancel" : "Close"}
        </ModalDismissButton>
        {method === "apikey" &&
          (savesBaseUrlOnly ? (
            <button
              className="modal-btn primary"
              disabled={busy}
              onClick={() => void saveBaseUrl()}
            >
              {busy ? "Saving…" : "Save base URL"}
            </button>
          ) : (
            <button
              className="modal-btn primary"
              disabled={!apiKey.trim() || busy}
              onClick={() => void submitApiKey()}
            >
              {busy ? "Connecting…" : "Connect"}
            </button>
          ))}
        {method === "oauth" && needCode && (
          <button
            className="modal-btn primary"
            disabled={!code.trim()}
            onClick={() => void submitCode()}
          >
            Submit
          </button>
        )}
        {method === "oauth" && !needCode && (
          <button
            className="modal-btn primary"
            disabled={busy || agyBlocked}
            onClick={() => void startOAuth()}
          >
            {busy ? "Waiting…" : "Continue"}
          </button>
        )}
      </div>
    </Modal>
  );
}
