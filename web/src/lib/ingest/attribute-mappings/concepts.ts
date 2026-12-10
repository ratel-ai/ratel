import {
  isReservedPropertyName,
  PROPERTY_NAME_PATTERN,
  RESERVED_PROPERTY_NAMES,
} from "@/lib/contracts/trace-properties";
import { isCredentialKey } from "@/lib/ingest/otlp-raw/redact";
import {
  isContentNamedKey,
  isKeptAttributeKey,
  MAX_KEY_LENGTH,
} from "@/lib/ingest/properties/keys";

/**
 * A mapping names the attribute keys that a project sends one concept under (ADR-0024). It names
 * keys only: it has no expression, no pattern and no detection rule.
 */

/** What Ratel finds in spans and a project can name its own keys for. */
export const ATTRIBUTE_CONCEPTS = ["session"] as const;
export type AttributeConcept = (typeof ATTRIBUTE_CONCEPTS)[number];

/** A project's own keys of each concept it maps, the first key first. */
export type AttributeMappings = Readonly<Partial<Record<AttributeConcept, readonly string[]>>>;

/** The most keys one concept has. */
export const MAX_MAPPED_KEYS = 3;

/**
 * The keys as a mapping stores them, or why it cannot. A key passes when spans store its value
 * ({@link isKeptAttributeKey}) and its name does not say message content, so a mapping never
 * shows a credential, an address or a prompt as an id. Instrumentation metadata keys pass.
 */
export function parseMappedKeys(
  raw: readonly string[],
): { ok: true; keys: string[] } | { ok: false; error: string } {
  const keys = raw.map((key) => key.trim());
  if (keys.length === 0) return { ok: false, error: "Pass at least one key." };
  if (keys.length > MAX_MAPPED_KEYS)
    return { ok: false, error: `A mapping has at most ${MAX_MAPPED_KEYS} keys.` };
  for (const [index, key] of keys.entries()) {
    const error = mappedKeyProblem(key);
    if (error) return { ok: false, error };
    if (keys.indexOf(key) !== index)
      return { ok: false, error: `The key ${key} is there two times.` };
  }
  return { ok: true, keys };
}

function mappedKeyProblem(key: string): string | null {
  if (key.length === 0) return "A key cannot be empty.";
  if (key.length > MAX_KEY_LENGTH) return `A key has at most ${MAX_KEY_LENGTH} characters.`;
  if (!PROPERTY_NAME_PATTERN.test(key))
    return `The key ${JSON.stringify(key)} is not valid. A key has only letters, digits, "_", "." and "-".`;
  if (isReservedPropertyName(key))
    return `The key ${key} is reserved. Do not use ${RESERVED_PROPERTY_NAMES.join(", ")}.`;
  if (key.startsWith("gen_ai.") || key.startsWith("ratel."))
    return `The key ${key} cannot be mapped. Ratel reads the gen_ai.* and ratel.* keys with its own rules.`;
  if (isCredentialKey(key)) return `The key ${key} names a credential. Use a key that holds an id.`;
  if (isContentNamedKey(key))
    return `The key ${key} names message content. Use a key that holds an id.`;
  if (!isKeptAttributeKey(key))
    return `The key ${key} names a location or an address. Use a key that holds an id.`;
  return null;
}
