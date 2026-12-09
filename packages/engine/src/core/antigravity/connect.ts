import type { AuthStorage } from "@prestyj/core";
import { GeminiAcpError, connectGemini } from "./acp-client.js";
import { saveAgyModels } from "./catalog.js";
import { findAgy } from "./executable.js";
import { agySuspension } from "./limits.js";

export interface AntigravityStatus {
  /** `agy` is on PATH (or the given binary exists). */
  installed: boolean;
  /** The user connected Antigravity in EZ Coder (auth.json marker). agy holds the login. */
  connected: boolean;
  /** Google suspended the account; new agy runs are blocked until restart. */
  suspended?: string;
}

export async function antigravityStatus(
  auth: Pick<AuthStorage, "hasProviderAuth">,
  env: NodeJS.ProcessEnv = process.env,
): Promise<AntigravityStatus> {
  const suspended = agySuspension();
  return {
    installed: findAgy(env) !== undefined,
    connected: await auth.hasProviderAuth("antigravity"),
    ...(suspended ? { suspended } : {}),
  };
}

/**
 * Connect Antigravity: open one agy session (signing in through agy's own ACP
 * `authenticate` when `signIn`), cache agy's model list, then record the
 * marker. Only ever runs because the user asked. Without `signIn`, a signed-out
 * agy rejects with `auth_required` so the caller can offer "Sign in".
 */
export async function connectAntigravity(
  auth: Pick<AuthStorage, "setAntigravityLogin">,
  options: { cwd: string; signIn?: boolean; binary?: string; agentDir?: string },
): Promise<void> {
  const client = connectGemini({ cwd: options.cwd, binary: options.binary, onUpdate: () => {} });
  try {
    const config = await client.startSession({ signIn: options.signIn ?? false });
    await saveAgyModels(config, { dir: options.agentDir });
    await auth.setAntigravityLogin();
  } catch (error) {
    if (error instanceof GeminiAcpError) throw error;
    throw new GeminiAcpError("failed", "Antigravity could not open a session.");
  } finally {
    client.close();
  }
}

/**
 * Connect because the user asked: reuse agy's own login, and only when agy has
 * none let it sign in with Google (`onSignIn` fires first so the UI can say so).
 */
export async function connectAntigravityAsked(
  auth: Pick<AuthStorage, "setAntigravityLogin">,
  options: { cwd: string; binary?: string; agentDir?: string; onSignIn?: () => void },
): Promise<void> {
  const { onSignIn, ...rest } = options;
  try {
    await connectAntigravity(auth, { ...rest, signIn: false });
  } catch (error) {
    if (!(error instanceof GeminiAcpError) || error.code !== "auth_required") throw error;
    onSignIn?.();
    await connectAntigravity(auth, { ...rest, signIn: true });
  }
}

/** Disconnect in EZ Coder only: agy's own Google login belongs to agy. */
export async function disconnectAntigravity(
  auth: Pick<AuthStorage, "clearAntigravityLogin">,
): Promise<void> {
  await auth.clearAntigravityLogin();
}
