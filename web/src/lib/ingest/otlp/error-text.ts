import { isErrorTextKey, redactErrorText } from "@/lib/ingest/otlp-raw/redact";
import { cutText } from "@/lib/platform/storable";
import type { AttrMap, AttrValue, DecodedSpan } from "./types";

/** More than any store keeps of one text (`MAX_ATTRIBUTE_BYTES`). */
const MAX_READ = 32_768;
/** The longest credential that the rules know (a private key). */
const LONGEST_CREDENTIAL = 8_200;

/**
 * Mask the credentials in the words of each span's error, in place, for every project: its status
 * message, and the error keys of its attributes, its resource, its events and its links. Each way that stores
 * values of spans calls it after the vocabulary passes and before anything is derived, so no copy
 * of the text (a tool call's `error_text`, an event's error type) holds a key.
 */
export function maskErrorText(spans: readonly DecodedSpan[]): void {
  // The spans of one resource share its attributes.
  const maps = new Set<AttrMap>();
  for (const span of spans) {
    if (span.statusMessage) span.statusMessage = masked(span.statusMessage);
    maps.add(span.attributes).add(span.resourceAttributes);
    for (const event of span.events) maps.add(event.attributes);
    for (const link of span.links ?? []) maps.add(link.attributes);
  }
  for (const map of maps)
    for (const key of Object.keys(map)) if (isErrorTextKey(key)) map[key] = maskedValue(map[key]);
}

function maskedValue(value: AttrValue): AttrValue {
  if (typeof value === "string") return masked(value);
  if (Array.isArray(value)) return value.map(maskedValue);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, maskedValue(entry)]),
    );
  return value;
}

/**
 * Of a longer text, what reads the same with and without the last part of what was read: a
 * credential that the read limit cut in two reads as text in one and is not there in the other.
 */
function masked(text: string): string {
  if (text.length <= MAX_READ) return redactErrorText(text);
  const longer = redactErrorText(text.slice(0, MAX_READ));
  const shorter = redactErrorText(text.slice(0, MAX_READ - LONGEST_CREDENTIAL));
  let same = 0;
  while (same < shorter.length && shorter[same] === longer[same]) same++;
  return cutText(longer, same);
}
