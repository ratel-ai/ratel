/**
 * The names that say a value is a credential. One list for the raw view (`redact.ts`) and for PII
 * Redaction (`lib/ingest/pii`). Safe for the browser: no import.
 */

/** A name's last part (lowercase, `-` as `_`) that names a credential. */
export const CREDENTIAL_NAME =
  /(^|_)(api_?key|access_?key|secret_?key|private_?key|secret|password|passwd|token|credentials?|authorization|cookie)$/;

export function normalizedName(name: string): string {
  return name.toLowerCase().replace(/-/g, "_");
}
