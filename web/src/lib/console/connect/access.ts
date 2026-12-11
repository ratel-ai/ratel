import { presetScopes } from "@/lib/platform/api-keys/scopes";

/** What a person lets the key of a connect code do, beyond sending traces. */
export type ConnectAccess = { sandboxes: boolean };

export const SEND_ONLY: ConnectAccess = { sandboxes: false };

/** What `ratel push` needs. */
const PUSH_SCOPES = ["sandboxes:read", "sandboxes:write"] as const;

/**
 * The scopes of a connect key: always the ingest ones; with `sandboxes`, also the push ones. An
 * ingest-only key stays publishable; one that may push is a secret key.
 */
export function connectScopes(access: ConnectAccess): string[] {
  return [...presetScopes("ingest"), ...(access.sandboxes ? PUSH_SCOPES : [])];
}

/** The scopes a grant issues: the ones stored on it, or (a grant made before them) ingest only. */
export function grantScopes(stored: readonly string[] | null): string[] {
  return stored ? [...stored] : [...presetScopes("ingest")];
}
