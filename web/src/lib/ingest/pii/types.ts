import type { RE2JS } from "re2js";
import type { PiiType } from "@/lib/ingest/pii/catalogue";

/**
 * The contract of the redaction pipeline. Safe for the browser.
 *
 *   collect ─► segments ─► detect (one detector after the other) ─► merge ─► mask ─► write back
 *
 * A detector only reads text and answers character ranges. Collecting, merging, masking and
 * writing back do not know which detector found a value, so a second detector (a model behind
 * HTTP) is one more entry in a list.
 */

export const MASK_STYLES = ["label", "partial", "hashed"] as const;
/** `label`: `[EMAIL]`. `partial`: `a***@e***.com`. `hashed`: `[EMAIL_3f9a1c]`, the same for the same value. */
export type MaskStyle = (typeof MASK_STYLES)[number];

/** What a finding of a project's own rule is: its label says what it is (`[POLICY_NUMBER]`). */
export const CUSTOM_TYPE = "CUSTOM";
export type FindingType = PiiType | typeof CUSTOM_TYPE;

/**
 * A project's own rules, made ready to run (`compileCustomRules`): lookups, and patterns on RE2,
 * whose time grows only with the length of the text.
 */
export interface CustomMatcher {
  /** Field name (in `fieldName` form) to label. */
  fields: Map<string, string>;
  /** Name endings (`policy_id` for `*_policy_id`) and their label. */
  endings: [ending: string, label: string][];
  /** First word of a phrase to the phrases that start with it, longest first. */
  terms: Map<string, { words: string[]; label: string }[]>;
  /** Values that stay readable, trimmed, lower case, one space between words. */
  allow: Set<string>;
  /** Patterns (regex), compiled on RE2, and their label. */
  patterns: { pattern: RE2JS; label: string }[];
}

/** What a project asks for, resolved from its settings. */
export interface PiiPolicy {
  types: ReadonlySet<PiiType>;
  /** Strict: a digit-only ID with a valid check digit counts without a context word. */
  strict: boolean;
  style: MaskStyle;
  /**
   * The key of hashed tokens (`piiHashKey`: the deployment's secret and the project's salt). Null
   * when the deployment has no secret: no token is made, and each value is its label.
   */
  salt: string | null;
  /** The project's own rules; absent or null when it has none. */
  custom?: CustomMatcher | null;
}

/** The object a value sits in: its field names, and whether it is a tool call or a tool result. */
export interface Scope {
  /** The field that holds this object (`store` in `{"store": {…}}`); null at the root. */
  name: string | null;
  keys: string[];
  tool: boolean;
  parent: Scope | null;
}

/** One piece of text to look at, with what is known about where it sits. */
export interface Segment {
  text: string;
  /** The name of the field that holds it; null for bare text. */
  key: string | null;
  scope: Scope | null;
  /** The key is a span attribute name (`user.email`), not a field of a JSON object. */
  topLevel: boolean;
  /** The value is a number: only its field name or a check digit can make it a finding. */
  numeric: boolean;
  /**
   * The text is the name of a field of an object, not a value (`{"ana@example.com": 1}`). Only a
   * rule whose match has a shape of its own reads it, and what it finds becomes a long hashed
   * token in every style, so that two names stay two names.
   */
  asKey?: true;
  /**
   * A session or end-user id: one finding replaces the whole value with a long hashed token, in
   * every style, so that grouping by user still works.
   */
  identity: boolean;
  /**
   * The text names a thing, as the name of a span does. The rules read it; a value found in
   * another text is not looked for in it (`repeats.ts`).
   */
  title?: true;
  /**
   * An object or array nested deeper than the collector walks (`MAX_NESTING`). Its text is empty;
   * the whole value is replaced with `[REDACTION_FAILED]` and counted as failed.
   */
  tooDeep?: true;
  /**
   * Where an offset of `text` stands in the string the collector was given. Only set when the
   * collector was asked to locate (the evaluation): ingest does not need it.
   */
  origin?: (offset: number) => number;
}

export interface PiiFinding {
  type: FindingType;
  /** The mask of a project's own rule (`POLICY_NUMBER`); set only when `type` is `CUSTOM`. */
  label?: string;
  /** Character range in the segment's text, end exclusive. */
  start: number;
  end: number;
  /** 0 to 1. */
  confidence: number;
  source: "rule" | "key" | "model";
  /** Which rule, for the evaluation. */
  rule?: string;
  /**
   * The name of the field that gave a value of JSON inside a text. Absent when no brace says
   * which record the field is in, so what stands near it may belong to something else, and for a
   * number with no quotes.
   */
  field?: string;
  /**
   * The range is a part of what was found: another finding won the rest (`mergeFindings`). A part
   * is masked as its label in every style, because a partial form or a token of a part says
   * nothing true about the value.
   */
  clipped?: true;
}

/** What a detector answers for one segment: its findings, or the error that stopped it. */
export type Detection = readonly PiiFinding[] | { error: unknown };

export interface PiiDetector {
  id: string;
  /** One answer per segment, in order. A batch, so that a remote detector sends one request. */
  detect(segments: readonly Segment[], policy: PiiPolicy): Detection[] | Promise<Detection[]>;
}

/**
 * A detector that cannot be reached. Nothing is stored without its answer, so the batch fails and
 * the queue delivers it again. The rules run in process, so none of today's detectors throws it.
 */
export class PiiDetectorUnavailableError extends Error {
  constructor(detector: string, options?: { cause?: unknown }) {
    super(`pii detector ${detector} is unavailable`, options);
    this.name = "PiiDetectorUnavailableError";
  }
}

/** What stands in for a value that could not be checked: the original is never stored. */
export const REDACTION_FAILED = "[REDACTION_FAILED]";
