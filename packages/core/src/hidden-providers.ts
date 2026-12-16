// Keep in sync with HIDDEN_PROVIDERS in ezcoder-app/src-tauri/src/auth.rs.
export const HIDDEN_PROVIDERS: readonly string[] = [];

export function isHiddenProvider(provider: string): boolean {
  return HIDDEN_PROVIDERS.includes(provider);
}
