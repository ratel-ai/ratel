import { isCredentialKey, redactText } from "@/lib/ingest/otlp-raw/redact";

/**
 * The redaction of a recorded tool call, before it is written. It applies the rules of the SDK's
 * `redact.ts` (`ratel-sdk/src/sandbox/ts/src/redact.ts`) to the secret values Ratel knows: each
 * value as it is, trimmed, inside JSON text, in a URL, in base64 and each of its long lines, the
 * longest first, never a value shorter than 4 characters; every string of the JSON value, object
 * keys too. Ratel rarely knows a customer's secret values, so three rules apply in all cases: a
 * value under a key that names a credential (`api_key`, `token`, `password`, `authorization`…),
 * a credential in a URL (a password, a `key=` or `token=` parameter), and a string with the shape
 * of a known credential (a bearer header, a provider key, a private key block).
 */

export const REDACTED = "[redacted]";

/** Shorter values are ordinary words and numbers: replacing them would destroy the output. */
const MIN_SECRET_LENGTH = 4;
/** A line of a secret with many lines. A shorter line can be an ordinary word or a bracket. */
const MIN_LINE_LENGTH = 8;

/** Strings with the shape of a credential, whatever the key that holds them. */
const CREDENTIAL_SHAPES: readonly RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/g,
  /\b(sk|rk|pk)-(?:ant-|proj-|live_|test_)?[A-Za-z0-9_-]{16,}/g,
  /\b(ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}/g,
  /\bxox[abposr]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\brtl_[A-Za-z0-9_-]{16,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
];

export type RecordingRedactor = {
  text(value: string): string;
  /** Every string of a JSON value, object keys too; the value of a credential key whole. */
  json<T>(value: T): T;
};

/** A redactor for recorded calls, with the secret values this caller knows (often none). */
export function createRecordingRedactor(secrets: readonly string[] = []): RecordingRedactor {
  const values = [...new Set(secrets.flatMap(variants))]
    .filter((value) => value.length >= MIN_SECRET_LENGTH)
    .sort((a, b) => b.length - a.length);
  const text = (value: string) => {
    const known = values.reduce((rest, secret) => rest.replaceAll(secret, REDACTED), value);
    const shaped = CREDENTIAL_SHAPES.reduce((rest, shape) => rest.replace(shape, REDACTED), known);
    return redactText(shaped);
  };
  const json = (value: unknown): unknown => {
    if (typeof value === "string") return nestedJson(value) ?? text(value);
    if (typeof value === "number" && values.includes(String(value))) return REDACTED;
    if (Array.isArray(value)) return value.map(json);
    if (value === null || typeof value !== "object") return value;
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        text(key),
        isCredentialKey(key) && item !== null && item !== "" ? REDACTED : json(item),
      ]),
    );
  };
  /** JSON text of an object or an array, redacted as JSON. Null when it is not JSON or nothing changes. */
  const nestedJson = (value: string): string | null => {
    const parsed = jsonContainer(value);
    if (parsed === null) return null;
    const redacted = JSON.stringify(json(parsed));
    return redacted === JSON.stringify(parsed) ? null : redacted;
  };
  return { text, json: json as RecordingRedactor["json"] };
}

/** The value of JSON text that holds an object or an array, else null. */
function jsonContainer(value: string): object | null {
  if (!/^\s*[[{]/.test(value)) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed !== null && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

/** A secret as it is, trimmed, inside JSON text, in a URL, in base64, and each of its lines. */
function variants(secret: string): string[] {
  const trimmed = secret.trim();
  return [
    secret,
    trimmed,
    JSON.stringify(secret).slice(1, -1),
    encodeURIComponent(secret),
    Buffer.from(secret).toString("base64"),
    ...secret.split(/\r?\n/).filter((line) => line.length >= MIN_LINE_LENGTH),
  ];
}
