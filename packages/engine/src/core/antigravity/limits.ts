// Daemon-wide guards for agy: a cap on live processes and a latch that stops
// every new agy start once Google reports the account disabled.

export const DEFAULT_AGY_MAX_SESSIONS = 3;
/** Google's Terms of Service appeal form for Antigravity, Gemini CLI and Code Assist. */
export const AGY_APPEAL_URL = "https://forms.gle/hGzM9MEUv2azZsrb9";

let maxSessions = DEFAULT_AGY_MAX_SESSIONS;
let active = 0;
let suspension: string | undefined;

export function setAgyMaxSessions(limit: number | undefined): void {
  maxSessions =
    limit !== undefined && Number.isInteger(limit) && limit >= 1 ? limit : DEFAULT_AGY_MAX_SESSIONS;
}

export function agyActiveSessions(): number {
  return active;
}

/** A free process slot, or the reason there is none. The release is idempotent. */
export function acquireAgySlot():
  { ok: true; release: () => void } | { ok: false; code: "busy" | "suspended"; message: string } {
  if (suspension !== undefined) return { ok: false, code: "suspended", message: suspension };
  if (active >= maxSessions) {
    return {
      ok: false,
      code: "busy",
      message: `${active} Antigravity sessions are already running (limit ${maxSessions}, setting \`antigravity.maxSessions\`). Wait for one to finish.`,
    };
  }
  active++;
  let released = false;
  return {
    ok: true,
    release: () => {
      if (released) return;
      released = true;
      active--;
    },
  };
}

/** Google's "disabled … violation of Terms of Service" reply, as the user-facing message. */
export function suspensionMessage(raw: string): string | undefined {
  if (
    !/disabled[\s\S]*violation of Terms of Service|violation of Terms of Service[\s\S]*disabled/i.test(
      raw,
    )
  )
    return undefined;
  const link = raw.match(/https:\/\/[^\s"'<>)]+/)?.[0] ?? AGY_APPEAL_URL;
  return `Google has disabled Antigravity on this account for a Terms of Service violation. EZ Coder will not start agy again until it restarts. Appeal once, signed in to that account: ${link}`;
}

export function markAgySuspended(message: string): void {
  suspension ??= message;
}

export function agySuspension(): string | undefined {
  return suspension;
}

/** A 429 or spent-quota reply; these are reported, never retried. */
export function isQuotaMessage(raw: string): boolean {
  return /\b429\b|RESOURCE_EXHAUSTED|quota|rate.?limit/i.test(raw);
}

/** Tests only. */
export function resetAgyLimits(): void {
  maxSessions = DEFAULT_AGY_MAX_SESSIONS;
  active = 0;
  suspension = undefined;
}
