import type { PiiType } from "@/lib/ingest/pii/catalogue";
import type { Scope } from "@/lib/ingest/pii/types";

/**
 * One pattern rule: a pattern, an optional check of the match, and optional context words.
 *
 * `context` words must stand near the match (or be the name of its field). With `needs: "always"`
 * the value has no shape of its own (a CVV is three digits), so the words are always needed. With
 * `needs: "unless-strict"` the value has a check digit that random numbers also pass, so the words
 * are needed except in Strict.
 *
 * A word ending in `*` matches as a prefix (`licen*`: licence, license).
 */
export interface PiiRule {
  /** Unique, and stable: the evaluation reports by it. */
  id: string;
  type: PiiType;
  /** Global. `findWithRule` sets its `lastIndex` to 0 before each search, so one object serves every call. */
  re: RegExp;
  validate?: (match: string, at: MatchPlace) => boolean;
  context?: readonly string[];
  needs?: "always" | "unless-strict";
  /**
   * The part of the match that is the value, as offsets into the match. The whole match when
   * absent. For `password=…`, only what follows the sign is masked.
   */
  range?: (match: RegExpMatchArray) => readonly [number, number] | null;
  /** The pattern cannot match text without a digit: skipped for such text. */
  digits?: boolean;
  confidence: number;
}

export interface MatchPlace {
  text: string;
  index: number;
  strict: boolean;
  /** The name of the field that holds the text, and the object around it, when it has one. */
  key?: string | null;
  scope?: Scope | null;
}

/** A check digit and a shape. */
export const CHECKED = 0.95;
/** A fixed prefix or a shape that little else has. */
export const SHAPED = 0.85;
/** Only its context words say what it is. */
export const CONTEXT_ONLY = 0.6;

/** `prefix` then `value` as groups 1 and 2: the value is what is masked. */
export function secondGroup(match: RegExpMatchArray): readonly [number, number] | null {
  const prefix = match[1] ?? "";
  const value = match[2];
  if (value === undefined) return null;
  return [prefix.length, prefix.length + value.length];
}
