import { isContentFreeAttributeKey } from "@/lib/ingest/otlp/content-keys";
import type {
  AttrMap,
  AttrValue,
  DecodedEvent,
  RawAnyValue,
  RawKeyValue,
} from "@/lib/ingest/otlp/types";
import { CREDENTIAL_NAME, normalizedName } from "@/lib/ingest/otlp-raw/credential-keys";
import { maskCredentials } from "@/lib/ingest/pii/credentials";

/**
 * What the raw view and the OTLP download show of the attributes a customer
 * sent (RC-454). Credentials never leave: credential-like keys (auth headers,
 * cookies, API keys, tokens, passwords, the process command line) become
 * `REDACTED`, and so do credential query params and URL passwords in a URL or
 * a path with a query. With the project's `read_content` off, only keys known
 * to carry no content are kept: what ingest keeps in `otel_spans`, plus the
 * OTel resource and transport namespaces. Raw bodies come before
 * normalization, so content can sit under any vendor's key; a keep-list is
 * the only safe filter.
 */

export interface RawViewPolicy {
  /** `session_replay_settings.read_content`: show message content. */
  readContent: boolean;
}

export const REDACTED = "[REDACTED]";

/** Keys whose text says what went wrong, under any vendor's name: `error.message`, `error_class`. */
const ERROR_TEXT_KEY =
  /(?:^|[._:/-])(?:errors?|exceptions?|stack_?trace|status_(?:description|message))(?:[._:/-]|$)/;
/** Of these, the ones that say what kind of error it is. */
const ERROR_KIND_KEY = /(?:^|[._])(?:error|exception)[._](?:type|code)$/;
/** What an error is, not what it says. */
const ERROR_KIND_KEYS: ReadonlySet<string> = new Set([
  "error.type",
  "error.code",
  "exception.type",
]);

/** OTel namespaces that describe the process, the host or the transport, never a message. */
const CONTENT_FREE_PREFIXES = [
  "service.",
  "telemetry.",
  "deployment.",
  "host.",
  "os.",
  "process.",
  "cloud.",
  "k8s.",
  "container.",
  "http.",
  "url.",
  "server.",
  "client.",
  "network.",
  "rpc.",
  "otel.",
] as const;
const CREDENTIAL_KEYS: ReadonlySet<string> = new Set([
  "process.command_line",
  "process.command_args",
]);
/** Query params that carry a credential beyond `CREDENTIAL_NAME`. */
const CREDENTIAL_PARAMS: ReadonlySet<string> = new Set([
  "key",
  "auth",
  "code",
  "sig",
  "signature",
  "x_amz_signature",
  "x_goog_signature",
]);
/** `scheme://user:password@`: the password runs to the last `@` before the host. */
const URL_PASSWORD = /(:\/\/[^/?#\s:@]*:)[^/?#\s]*@/g;
const QUERY_PARAM = /([?&;])([^=&#;?\s]+)=([^&#;\s]*)/g;
const BARE_QUERY_PARAM = /(^|[?&;])([^=&#;?\s]+)=([^&#;\s]*)/g;
/** A path with a query: `/v1/models?…`, alone or after a word (`GET /v1?…`). */
const PATH_WITH_QUERY = /(^|\s)\/[^\s?]*\?/;

export function redactAttributes(
  attributes: AttrMap,
  policy: RawViewPolicy,
  nested = false,
  /** The error key that holds these attributes: each text in them is its text. */
  errorKey?: string,
): AttrMap {
  const out: AttrMap = {};
  for (const [key, value] of Object.entries(attributes)) {
    if (!nested && !policy.readContent && !isContentFreeKey(key)) continue;
    out[key] = isCredentialKey(key) ? REDACTED : redactValue(errorKey ?? key, value, policy);
  }
  return out;
}

export function redactEvent(event: DecodedEvent, policy: RawViewPolicy): DecodedEvent {
  return {
    ...event,
    name: redactText(event.name),
    attributes: redactAttributes(event.attributes, policy),
  };
}

export function redactKeyValues(
  values: RawKeyValue[] | undefined,
  policy: RawViewPolicy,
  nested = false,
  errorKey?: string,
): RawKeyValue[] | undefined {
  if (!values) return values;
  return values.flatMap((entry) => {
    const key = entry.key ?? "";
    if (!nested && !policy.readContent && !isContentFreeKey(key)) return [];
    const value = isCredentialKey(key)
      ? { stringValue: REDACTED }
      : redactAnyValue(errorKey ?? key, entry.value, policy);
    return [{ ...entry, value }];
  });
}

/** Free text (a span name): URL credentials only. */
export function redactText(text: string): string {
  return redactUrlText("", text);
}

/**
 * The words of an error (a status message, an exception's message or stack trace): the keys,
 * tokens and passwords that the PII rules know (`[API_KEY]`), then the URL credentials. Call it
 * before a cut: half of a key no longer reads as one. Text that is masked already stays as it is.
 */
export function redactErrorText(text: string): string {
  return redactText(maskCredentials(text));
}

/** A key whose text is the words of an error. */
export function isErrorTextKey(key: string): boolean {
  const words = key.replace(/([a-z])([A-Z])|([A-Z])([A-Z][a-z])/g, "$1$3_$2$4");
  return ERROR_TEXT_KEY.test(words.toLowerCase());
}

function isContentFreeKey(key: string): boolean {
  if (isErrorTextKey(key) && !ERROR_KIND_KEY.test(key)) return false;
  return (
    ERROR_KIND_KEYS.has(key) ||
    isContentFreeAttributeKey(key) ||
    CONTENT_FREE_PREFIXES.some((prefix) => key.startsWith(prefix))
  );
}

/** A key that names a credential: auth headers, cookies, API keys, tokens, passwords, the command line. */
export function isCredentialKey(key: string): boolean {
  const lower = key.toLowerCase();
  if (CREDENTIAL_KEYS.has(lower)) return true;
  return CREDENTIAL_NAME.test(normalizedName(lower.slice(lower.lastIndexOf(".") + 1)));
}

function redactValue(key: string, value: AttrValue, policy: RawViewPolicy): AttrValue {
  if (typeof value === "string") return redactKeyText(key, value);
  if (Array.isArray(value)) return value.map((item) => redactValue(key, item, policy));
  if (value && typeof value === "object")
    return redactAttributes(value, policy, true, isErrorTextKey(key) ? key : undefined);
  return value;
}

function redactAnyValue(
  key: string,
  value: RawAnyValue | undefined,
  policy: RawViewPolicy,
): RawAnyValue | undefined {
  if (!value) return value;
  if (typeof value.stringValue === "string")
    return { ...value, stringValue: redactKeyText(key, value.stringValue) };
  if (value.arrayValue) {
    return {
      arrayValue: {
        values: value.arrayValue.values?.map((item) => redactAnyValue(key, item, policy) ?? {}),
      },
    };
  }
  if (value.kvlistValue) {
    const errorKey = isErrorTextKey(key) ? key : undefined;
    return {
      kvlistValue: { values: redactKeyValues(value.kvlistValue.values, policy, true, errorKey) },
    };
  }
  return value;
}

function redactKeyText(key: string, text: string): string {
  return isErrorTextKey(key) ? redactErrorText(text) : redactUrlText(key, text);
}

/** Credential query params and URL passwords in a URL, a path with a query, or a bare query (`url.query`). */
function redactUrlText(key: string, text: string): string {
  const bareQuery = key.toLowerCase().endsWith("url.query");
  if (!bareQuery && !text.includes("://") && !PATH_WITH_QUERY.test(text)) return text;
  return text
    .replace(URL_PASSWORD, `$1${REDACTED}@`)
    .replace(
      bareQuery ? BARE_QUERY_PARAM : QUERY_PARAM,
      (match, separator: string, name: string) =>
        isCredentialParam(name) ? `${separator}${name}=${REDACTED}` : match,
    );
}

function isCredentialParam(name: string): boolean {
  const normalized = normalizedName(safeDecode(name));
  return CREDENTIAL_PARAMS.has(normalized) || CREDENTIAL_NAME.test(normalized);
}

function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}
