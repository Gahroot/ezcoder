import type { Provider } from "@prestyj/ai";
import {
  AUTH_PROVIDERS,
  getDefaultModel,
  getModel,
  getModelsForProvider,
  isPaidModel,
  type ModelInfo,
} from "@prestyj/core";

/**
 * An actionable CLI startup error: keep its details rather than guessing from
 * keywords. Lives here (not in the CLI's error-handler) because the startup
 * resolvers below throw it; the CLI re-exports it.
 */
export class CliStartupError extends Error {}

/** A resolved startup provider + model for an AgentSession. */
export interface ResolvedStart {
  provider: Provider;
  model: string;
}

/** The boot-time provider resolution, plus whether the user is logged in. */
export interface ResolvedStartResult extends ResolvedStart {
  /** False when no provider has usable credentials — the sidecar boots anyway
   *  (logged-out, login endpoints reachable) instead of crashing. */
  loggedIn: boolean;
}

/** Minimal auth surface needed to decide the startup provider (testable). */
export interface ProviderAuthLookup {
  hasProviderAuth(provider: string): Promise<boolean>;
  /** First of `keys` with a stored credential (see AuthStorage.pickStorageKey). */
  pickStorageKey(keys: string[]): Promise<string | undefined>;
}

/**
 * True when `model` can actually authenticate. Provider-level auth isn't enough
 * for models pinned to specific credentials (`authStorageKeys`): OAuth-only
 * Kimi models need the Kimi sign-in, not the API key.
 */
async function modelHasAuth(auth: ProviderAuthLookup, model: ModelInfo): Promise<boolean> {
  if (!model.authStorageKeys) return true;
  return (await auth.pickStorageKey(model.authStorageKeys)) !== undefined;
}

/** The provider's default model, when this login can actually use it. */
async function usableDefault(
  auth: ProviderAuthLookup,
  provider: Provider,
): Promise<string | undefined> {
  const model = getDefaultModel(provider);
  return (await modelHasAuth(auth, model)) ? model.id : undefined;
}

/**
 * Pick a provider/model the user is logged into, preferring the saved defaults.
 * Mirrors the CLI's resolveActiveProvider, but NEVER throws when logged out:
 * instead it falls back to `preferred` + its default model and reports
 * `loggedIn: false`. This is what lets the ezcoder-app sidecar boot (and serve the
 * login endpoints) for a fresh user with no credentials — throwing here used to
 * kill the sidecar before it listened, making login impossible.
 *
 * Credentials resolve lazily at prompt time, so a logged-out boot is safe: a
 * prompt sent before login fails cleanly through the run's error handling.
 */
export async function resolveStartOrFallback(
  auth: ProviderAuthLookup,
  allProviders: readonly Provider[],
  preferred: Provider,
  savedModel: string | undefined,
): Promise<ResolvedStartResult> {
  const loggedIn: Provider[] = [];
  for (const p of allProviders) {
    if (await auth.hasProviderAuth(p)) loggedIn.push(p);
  }

  if (loggedIn.length === 0) {
    // Logged-out fallback: boot with the preferred provider's default model so
    // the sidecar still starts and the login flow is reachable.
    return { provider: preferred, model: getDefaultModel(preferred).id, loggedIn: false };
  }

  if (loggedIn.includes(preferred)) {
    // A saved model this login can't authenticate (e.g. picked, then backed out
    // of, a model needing a credential the user never configured) must not lock
    // the project: fall back to the provider default, then to another provider.
    const saved = savedModel ? getModel(savedModel) : undefined;
    if (saved?.provider === preferred && (await modelHasAuth(auth, saved))) {
      return { provider: preferred, model: saved.id, loggedIn: true };
    }
    const model = await usableDefault(auth, preferred);
    if (model) return { provider: preferred, model, loggedIn: true };
  }

  for (const provider of loggedIn) {
    if (provider === preferred) continue;
    const model = await usableDefault(auth, provider);
    if (model) return { provider, model, loggedIn: true };
  }

  // Every logged-in provider's default needs a credential that's missing —
  // keep the old behaviour rather than claiming the user is logged out.
  const provider = loggedIn[0]!;
  return { provider, model: getDefaultModel(provider).id, loggedIn: true };
}

export interface RequestedStart {
  provider?: string;
  model?: string;
}

function resolveRequestedStart(
  requested: RequestedStart,
  savedModel: string | undefined,
): ResolvedStart | undefined {
  const provider = AUTH_PROVIDERS.find(({ value }) => value === requested.provider)?.value as
    Provider | undefined;
  if (requested.provider !== undefined && !provider) {
    throw new CliStartupError(
      `Unsupported --provider ${JSON.stringify(requested.provider)}. Run "ezcoder login" to see available providers.`,
    );
  }
  if (requested.model === undefined) {
    if (!provider) return undefined;
    // --provider alone can keep the saved model, but only if it belongs to that provider.
    const saved = savedModel ? getModel(savedModel) : undefined;
    return {
      provider,
      model: saved?.provider === provider ? saved.id : getDefaultModel(provider).id,
    };
  }

  const providerModel =
    provider && getModelsForProvider(provider).find((m) => m.id === requested.model);
  const model = providerModel ?? getModel(requested.model);
  if (!model) {
    throw new CliStartupError(
      `Unknown --model ${JSON.stringify(requested.model)}. Check the model ID in /model.`,
    );
  }
  if (provider && model.provider !== provider) {
    throw new CliStartupError(
      `Model ${JSON.stringify(model.id)} belongs to provider "${model.provider}", not "${provider}". Use --provider ${model.provider} or select another model.`,
    );
  }
  if (!AUTH_PROVIDERS.some(({ value }) => value === model.provider)) {
    throw new CliStartupError(
      `Model ${JSON.stringify(model.id)} uses provider "${model.provider}", which is unavailable in the interactive CLI.`,
    );
  }
  return { provider: model.provider, model: model.id };
}

/**
 * Pick the provider/model to start with. If the preferred provider isn't
 * one the user is logged into, fall back to the first provider they ARE
 * logged into (in login-screen order). Explicit requests never switch providers.
 *
 * This prevents the CLI from crashing with "Not logged in" on startup just
 * because settings.json remembers a provider the user later logged out of.
 */
export async function resolveActiveProvider(
  authStorage: Pick<ProviderAuthLookup, "hasProviderAuth">,
  preferred: Provider,
  savedModel: string | undefined,
  requested: RequestedStart = {},
): Promise<ResolvedStart & { loggedInProviders: Provider[] }> {
  const explicit = resolveRequestedStart(requested, savedModel);
  const loggedInProviders: Provider[] = [];
  for (const { value } of AUTH_PROVIDERS) {
    const p = value as Provider;
    if (await authStorage.hasProviderAuth(p)) loggedInProviders.push(p);
  }

  if (explicit) {
    if (!loggedInProviders.includes(explicit.provider)) {
      throw new CliStartupError(
        `The requested provider "${explicit.provider}" has no sign-in. Run "ezcoder login" and authenticate with "${explicit.provider}".`,
      );
    }
    return { ...explicit, loggedInProviders };
  }

  if (loggedInProviders.length === 0) {
    throw new Error('Not logged in to any provider. Run "ezcoder login" to authenticate.');
  }

  if (loggedInProviders.includes(preferred)) {
    const savedModelInfo = savedModel ? getModel(savedModel) : undefined;
    return {
      provider: preferred,
      model:
        savedModelInfo?.provider === preferred ? savedModelInfo.id : getDefaultModel(preferred).id,
      loggedInProviders,
    };
  }

  // Preferred provider isn't authenticated — fall back to the first one
  // that is, and use that provider's default model (the saved model
  // belonged to a provider the user can no longer reach).
  const provider = loggedInProviders[0]!;
  return { provider, model: getDefaultModel(provider).id, loggedInProviders };
}

/** Finalize CLI startup after credential refresh, which can fail or leave only some model keys. */
export function resolveAuthenticatedStart(
  preferred: ResolvedStart,
  loggedInProviders: readonly Provider[],
  modelResolves: (provider: Provider, model: string) => boolean,
  requested: RequestedStart = {},
): ResolvedStart {
  if (modelResolves(preferred.provider, preferred.model)) return preferred;

  if (requested.model !== undefined) {
    throw new CliStartupError(
      `Cannot authenticate model "${preferred.model}" with provider "${preferred.provider}". Run "ezcoder login" and configure the credentials required by that model.`,
    );
  }

  function resolvableModelFor(provider: Provider): string | undefined {
    const def = getDefaultModel(provider).id;
    if (modelResolves(provider, def)) return def;
    // Never silently fall back to a paid model.
    return getModelsForProvider(provider).find(
      (m) => !isPaidModel(m.id) && modelResolves(provider, m.id),
    )?.id;
  }

  const sameProvider = resolvableModelFor(preferred.provider);
  if (sameProvider) return { provider: preferred.provider, model: sameProvider };
  if (requested.provider !== undefined) {
    throw new CliStartupError(
      `Cannot authenticate the requested provider "${preferred.provider}". Run "ezcoder login" to re-authenticate.`,
    );
  }
  for (const provider of loggedInProviders) {
    if (provider === preferred.provider) continue;
    const model = resolvableModelFor(provider);
    if (model) return { provider, model };
  }
  throw new Error(
    'All logged-in providers expired or failed to authenticate. Run "ezcoder login" to re-authenticate.',
  );
}
