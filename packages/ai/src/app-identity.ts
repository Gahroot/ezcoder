export interface AppIdentity {
  /** Product name shown to users in errors and sign-in pages, e.g. "EZ Coder". */
  name: string;
  /** Sent where a provider needs a User-Agent; never another vendor's. */
  userAgent: string;
}

/** EZ Coder's own client identity. Sent where a provider needs a User-Agent; never another vendor's. */
export const EZ_CODER_USER_AGENT = "ezcoder (+https://github.com/Gahroot/ezcoder)";

const DEFAULT_IDENTITY: AppIdentity = {
  name: "EZ Coder",
  userAgent: EZ_CODER_USER_AGENT,
};

let identity: AppIdentity = DEFAULT_IDENTITY;

/** Set the app name and User-Agent the framework uses. Omitted fields keep their current value. */
export function configureAppIdentity(next: Partial<AppIdentity>): void {
  identity = { ...identity, ...next };
}

export function getAppIdentity(): AppIdentity {
  return identity;
}

/** Restore the EZ Coder defaults (tests). */
export function resetAppIdentity(): void {
  identity = DEFAULT_IDENTITY;
}
