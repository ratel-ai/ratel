import { isReservedPropertyName, PROPERTY_NAME_PATTERN } from "@/lib/contracts/trace-properties";
import { attrScalarText } from "@/lib/ingest/otlp/anyvalue";
import { ancestorsOf, indexSpans } from "@/lib/ingest/otlp/attr-resolve";
import { isContentFreeAttributeKey } from "@/lib/ingest/otlp/content-keys";
import type { AttrMap, AttrValue, DecodedSpan } from "@/lib/ingest/otlp/types";
import { isCredentialKey } from "@/lib/ingest/otlp-raw/redact";
import { cutText } from "@/lib/platform/storable";
import { standardProperty, standardPropertyOf } from "./standard";

/**
 * The pure half of trace properties: which property keys an export carries, and the value of each
 * indexed property on each span. No database and no flag here: `ingest.ts` and the backfill call it.
 */

/** Who defines a property: the curated standard list, or the customer's own attribute key. */
export type PropertySource = "standard" | "user";

export interface PropertySighting {
  source: PropertySource;
  /** How many spans (or resources) of the export carried it. */
  count: number;
}

/** Each span's values, by span id: only the spans with at least one value. */
export type PropertyValuesBySpan = ReadonlyMap<string, Readonly<Record<string, string>>>;

/** The longest key name recorded. A longer key is not a property. */
export const MAX_KEY_LENGTH = 100;
/** A stored value is cut to this many characters. */
export const MAX_VALUE_LENGTH = 256;
export const NO_PROPERTY_VALUES: PropertyValuesBySpan = new Map();
/** The most attribute keys {@link propertyNameOf} remembers. */
const MAX_MEMO = 10_000;
const KEY_NAMES = new Map<string, string | null>();

/**
 * Keys that instrumentation writes about itself, never a customer's property: the OTel SDK and
 * process, and the namespaces of the conventions ingest maps. The metadata prefixes under them are
 * the customer's own keys and stay detectable.
 */
const INSTRUMENTATION_PREFIXES = [
  "otel.",
  "telemetry.",
  "process.",
  "ai.",
  "llm.",
  "input.",
  "output.",
  "openinference.",
  "traceloop.",
  "mastra.",
  "langfuse.",
  "logfire.",
  "mcp.",
  "gcp.vertex.agent.",
] as const;
const METADATA_PREFIXES = [
  "ai.telemetry.metadata.",
  "ai.settings.context.",
  "mastra.metadata.",
  "traceloop.association.properties.",
] as const;
/** A last key segment that names message content. */
const CONTENT_NAME =
  /^(prompts?|completions?|messages?|content|text|body|input|output|response|query|instructions?|arguments|args|result|documents?)$/;
/**
 * Instrumentation keys that carry message content but whose last segment names no content: the
 * OpenInference `input.*` / `output.*` values and the Vercel AI SDK's structured response.
 */
const CONTENT_PREFIXES = ["input.", "output."] as const;
const CONTENT_KEYS: ReadonlySet<string> = new Set(["ai.response.object", "ai.response.toolCalls"]);
/** A key that may hold an address or a position: the location attributes resolve and drop them. */
const LOCATION_NAME = /^(address|ip|client_ip|peer_ip|lat|lon|latitude|longitude)$/;

/** The property keys of an export: each span's own keys, and each resource's own keys once. */
export function detectPropertyKeys(spans: readonly DecodedSpan[]): Map<string, PropertySighting> {
  const detected = new Map<string, PropertySighting>();
  const resources = new Set<AttrMap>();
  const see = (attributes: AttrMap) => {
    for (const key of Object.keys(attributes)) {
      const name = propertyNameOf(key);
      if (name === null || !isScalar(attributes[key])) continue;
      const standard = standardPropertyOf(key) !== undefined;
      const kept = detected.get(name);
      if (kept) kept.count += 1;
      else detected.set(name, { source: standard ? "standard" : "user", count: 1 });
    }
  };
  for (const span of spans) {
    see(span.attributes);
    if (resources.has(span.resourceAttributes)) continue;
    resources.add(span.resourceAttributes);
    see(span.resourceAttributes);
  }
  return detected;
}

/**
 * The property name of an attribute key: its canonical name, the key itself, or null for a key
 * that is no property. Memoized: an export repeats the same keys on every span.
 */
function propertyNameOf(key: string): string | null {
  let name = KEY_NAMES.get(key);
  if (name !== undefined) return name;
  name = standardPropertyOf(key)?.name ?? (isPropertyKey(key) ? key : null);
  if (KEY_NAMES.size >= MAX_MEMO) KEY_NAMES.clear();
  KEY_NAMES.set(key, name);
  return name;
}

/**
 * Whether an attribute key is a property of the user's own that a person can index (RTL-1775): a
 * key {@link isPropertyKey} accepts and no standard property maps. RQL refuses a filter or a
 * group-by on its span attribute until it is indexed.
 */
export function isCustomAttributeKey(key: string): boolean {
  return standardPropertyOf(key) === undefined && propertyNameOf(key) !== null;
}

/**
 * Whether spans store a key the sender set (RTL-1775, decided 2026-12-04): any key with a valid
 * property name, instrumentation and content-named keys included, but never `gen_ai.*` or
 * `ratel.*` (their own rules keep them), a reserved name, a credential or a location. Content-named
 * keys are kept as the sender sent them, as `gen_ai.*` content is, and are never indexed.
 */
export function isKeptAttributeKey(key: string): boolean {
  if (key.length === 0 || key.length > MAX_KEY_LENGTH) return false;
  if (!PROPERTY_NAME_PATTERN.test(key) || isReservedPropertyName(key)) return false;
  if (key.startsWith("gen_ai.") || key.startsWith("ratel.")) return false;
  if (key.startsWith("geo.") || isCredentialKey(key)) return false;
  return !LOCATION_NAME.test(key.slice(key.lastIndexOf(".") + 1).toLowerCase());
}

/**
 * The sender's own attributes of a map (RTL-1775): each scalar value of a
 * {@link isKeptAttributeKey} key, a string cut to {@link MAX_VALUE_LENGTH}. `truncated` when a
 * value was cut.
 */
export function customAttributes(attributes: AttrMap): { attributes: AttrMap; truncated: boolean } {
  const out: AttrMap = {};
  let truncated = false;
  for (const [key, value] of Object.entries(attributes)) {
    if (!isScalar(value) || !isKeptAttributeKey(key)) continue;
    if (typeof value === "string" && value.length > MAX_VALUE_LENGTH) {
      out[key] = cutText(value, MAX_VALUE_LENGTH);
      truncated = true;
    } else out[key] = value;
  }
  return { attributes: out, truncated };
}

/** The names whose values go in `properties`: a standard property with a column is not stored twice. */
export function storedPropertyNames(names: Iterable<string>): Set<string> {
  const stored = new Set<string>();
  for (const name of names) if (!standardProperty(name)?.column) stored.add(name);
  return stored;
}

/**
 * The value of each of `names` on each span: the span's own key, then its ancestors' in the
 * export, then its resource's, cut to {@link MAX_VALUE_LENGTH}. A standard name reads its keys in
 * priority order. Only scalar values; a number or a boolean is stored as its text.
 */
export function propertyValues(
  spans: readonly DecodedSpan[],
  names: ReadonlySet<string>,
): Map<string, Record<string, string>> {
  const out = new Map<string, Record<string, string>>();
  if (names.size === 0) return out;
  const lookups = [...names].map((name) => ({
    name,
    keys: standardProperty(name)?.keys ?? [name],
  }));
  const byId = indexSpans(spans);
  for (const span of spans) {
    const maps = [
      span.attributes,
      ...ancestorsOf(span, byId).map((ancestor) => ancestor.attributes),
      span.resourceAttributes,
    ];
    let values: Record<string, string> | undefined;
    for (const { name, keys } of lookups) {
      const value = firstScalar(maps, keys);
      if (value === undefined) continue;
      values ??= {};
      values[name] = cutText(value, MAX_VALUE_LENGTH);
    }
    if (values) out.set(span.spanId, values);
  }
  return out;
}

/**
 * Whether a key the standard list does not map may be a property: short enough, made of letters,
 * digits, `_`, `.` and `-` only, no reserved name, not `gen_ai.*`, `ratel.*` or a key spans store,
 * not instrumentation, content, a credential or a location.
 */
export function isPropertyKey(key: string): boolean {
  if (key.length === 0 || key.length > MAX_KEY_LENGTH) return false;
  if (!PROPERTY_NAME_PATTERN.test(key) || isReservedPropertyName(key)) return false;
  if (key.startsWith("gen_ai.") || key.startsWith("ratel.") || isContentFreeAttributeKey(key))
    return false;
  if (standardProperty(key)) return false;
  if (
    INSTRUMENTATION_PREFIXES.some((prefix) => key.startsWith(prefix)) &&
    !METADATA_PREFIXES.some((prefix) => key.startsWith(prefix) && key.length > prefix.length)
  )
    return false;
  if (key.startsWith("geo.") || isCredentialKey(key)) return false;
  return !namesContentOrLocation(key);
}

/**
 * Whether a key the sender set may carry message content (RTL-1775): its last segment names
 * content, or instrumentation writes content under it. Spans keep it as sent, the size bound drops
 * it before the sender's other keys, and no one can index it.
 */
export function isContentNamedKey(key: string): boolean {
  if (CONTENT_KEYS.has(key) || CONTENT_PREFIXES.some((prefix) => key.startsWith(prefix)))
    return true;
  return CONTENT_NAME.test(key.slice(key.lastIndexOf(".") + 1).toLowerCase());
}

/** Whether the last segment of a key names message content, an address or a position. */
export function namesContentOrLocation(key: string): boolean {
  const last = key.slice(key.lastIndexOf(".") + 1).toLowerCase();
  return CONTENT_NAME.test(last) || LOCATION_NAME.test(last);
}

function firstScalar(maps: readonly AttrMap[], keys: readonly string[]): string | undefined {
  for (const map of maps)
    for (const key of keys) {
      const value = attrScalarText(map, key);
      if (value) return value;
    }
  return undefined;
}

function isScalar(value: AttrValue | undefined): value is string | number | boolean {
  if (typeof value === "string") return value.trim().length > 0;
  return typeof value === "number" ? Number.isFinite(value) : typeof value === "boolean";
}
