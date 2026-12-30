import { type PiiType, piiTypeInfo } from "@/lib/ingest/pii/catalogue";
import { findCustom } from "@/lib/ingest/pii/custom-rules";
import { readable } from "@/lib/ingest/pii/readable";
import { FIELD_IN_TEXT, fieldName, fieldType } from "@/lib/ingest/pii/rules/field-names";
import { PII_RULES } from "@/lib/ingest/pii/rules/index";
import { CHECKED, type PiiRule, SHAPED } from "@/lib/ingest/pii/rules/rule";
import type {
  Detection,
  PiiDetector,
  PiiFinding,
  PiiPolicy,
  Scope,
  Segment,
} from "@/lib/ingest/pii/types";

/**
 * The rule detector: patterns with check digits and context words, and field names. It runs in
 * process and gives the same answer for the same text every time, so a delivery that is repeated
 * stores the same rows.
 */

/** How far from a match a context word may stand. */
const BEFORE = 60;
const AFTER = 30;
/** For a value with no shape: how far back its word is looked for, and how much may stand between. */
const INTRO_BEFORE = 48;
const INTRO_GAP = 24;
/** A field name counts for its whole value. */
const FIELD_CONFIDENCE = 0.8;

const contexts = new Map<PiiRule, RegExp>();

/** One pattern for a rule's context words: whole words, or prefixes for a word ending in `*`. */
function contextOf(rule: PiiRule): RegExp | null {
  if (!rule.context) return null;
  let compiled = contexts.get(rule);
  if (!compiled) {
    const words = rule.context.map((word) => {
      const prefix = word.endsWith("*");
      const text = (prefix ? word.slice(0, -1) : word).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return prefix ? text : `${text}(?![\\p{L}\\p{N}])`;
    });
    compiled = new RegExp(`(?<![\\p{L}\\p{N}])(?:${words.join("|")})`, "iu");
    contexts.set(rule, compiled);
  }
  return compiled;
}

/**
 * Whether a context word introduces the value at `index`: it stands just before it, with no other
 * number in between. A value with no shape of its own (three digits, a date) is everywhere in
 * telemetry, so "CVV" twenty words away says nothing about it.
 */
function introduces(context: RegExp, text: string, index: number): boolean {
  const before = text.slice(Math.max(0, index - INTRO_BEFORE), index);
  let rest = before;
  let gap: string | null = null;
  // The last context word before the value.
  for (let match = context.exec(rest); match; match = context.exec(rest)) {
    rest = rest.slice(match.index + match[0].length);
    gap = rest;
    if (match[0].length === 0) break;
  }
  return gap !== null && gap.length <= INTRO_GAP && !/\d/.test(gap);
}

/** Whether a rule's context words are needed: always for a value with no shape, else unless Strict. */
export function ruleNeedsContext(rule: PiiRule, strict: boolean): boolean {
  if (!rule.context) return false;
  return rule.needs === "always" || !strict;
}

/** An international dialing prefix just before a match: the digits after it are a phone number. */
const DIALING_PREFIX = /\+\d{1,3}[ .-]?$/;

/** A field name as words: `registreNational` and `registre_national` are "registre national". */
const wordsOf = (key: string) => key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_.-]+/g, " ");

/** A field that says it holds the id of a record: `id`, `invocation_id`, `spanId`, `uuid`. */
const ID_FIELD = /(?:^| )(?:ids?|uids?|uuid|guid)$/i;
/** The groups whose rules stand on a check digit: one id in ten passes one by chance. */
const CHECK_DIGIT_GROUPS: ReadonlySet<string> = new Set(["financial", "government", "device"]);

/**
 * Under a field that holds the id of a record, a number that passes a check digit is still that
 * id (a UUID has a valid Belgian IBAN in it once in 16,000). It counts only when the field's own
 * name says what it is (`tax_id`, `national_id`), or in Strict.
 */
function isRecordId(rule: PiiRule, key: string | null, strict: boolean): boolean {
  if (strict || key === null) return false;
  const words = wordsOf(key);
  if (!ID_FIELD.test(words) || !CHECK_DIGIT_GROUPS.has(piiTypeInfo(rule.type).group)) return false;
  return !contextOf(rule)?.test(words);
}

/** The findings of one pattern rule in one text, whatever the policy's types. */
export function findWithRule(
  rule: PiiRule,
  segment: Pick<Segment, "text" | "key"> & Partial<Pick<Segment, "scope">>,
  policy: Pick<PiiPolicy, "strict">,
  options: { ignoreContext?: boolean } = {},
): PiiFinding[] {
  const { text } = segment;
  const out: PiiFinding[] = [];
  if (isRecordId(rule, segment.key, policy.strict)) return out;
  const context = options.ignoreContext ? null : contextOf(rule);
  const wanted = context !== null && ruleNeedsContext(rule, policy.strict);
  // A field name is context for its value: `{"cvv": "123"}`.
  const named = wanted && segment.key !== null && context.test(wordsOf(segment.key));
  // Not `matchAll`: when a match fails its check, the search goes on one character later, so
  // that "CVV 785 5216-5345-2444-8849" still gives the card after the three digits.
  const re = rule.re;
  re.lastIndex = 0;
  for (let match = re.exec(text); match; match = re.exec(text)) {
    const index = match.index;
    if (match[0].length === 0) re.lastIndex = index + 1;
    let start = index;
    let end = index + match[0].length;
    if (rule.range) {
      const range = rule.range(match);
      if (!range) continue;
      start = index + range[0];
      end = index + range[1];
    }
    if (end <= start) continue;
    if (
      rule.validate &&
      !rule.validate(text.slice(start, end), {
        text,
        index,
        strict: policy.strict,
        key: segment.key,
        scope: segment.scope,
      })
    ) {
      re.lastIndex = index + 1;
      continue;
    }
    // In Strict a check digit alone counts, so "+34 612 345 678" would pass as a Canadian SIN.
    if (
      !wanted &&
      rule.needs === "unless-strict" &&
      DIALING_PREFIX.test(text.slice(Math.max(0, index - 5), index))
    ) {
      continue;
    }
    if (wanted && !named) {
      if (rule.needs === "always") {
        if (!introduces(context, text, index)) continue;
      } else {
        const near = text.slice(Math.max(0, index - BEFORE), index + match[0].length + AFTER);
        if (!context.test(near)) continue;
      }
    }
    out.push({
      type: rule.type,
      start,
      end,
      confidence: rule.confidence,
      source: "rule",
      rule: rule.id,
    });
  }
  return out;
}

/** The field that holds an object, just before its brace: `"user": {`. */
const HOLDER = /\\?"([A-Za-z_][\w.-]{0,60})\\?"\s*:\s*$/;
const HOLDER_CHARS = 80;

/**
 * The object each field of the text sits in, told by the braces between the fields. Cut text can
 * start inside an object: its closing brace ends what came before. An object the text ends inside
 * has lost fields (a name whose email was cut off), so it counts as having those of the object
 * before it in the same list.
 */
function objectsInText(text: string, fields: readonly RegExpMatchArray[]): Scope[] {
  const object = (name: string | null, parent: Scope | null = null): Scope => ({
    name,
    keys: [],
    tool: false,
    parent,
  });
  const open: { scope: Scope; before: Scope | null; last: Scope | null }[] = [
    { scope: object(null), before: null, last: null },
  ];
  const top = () => open[open.length - 1];
  let at = 0;
  const readTo = (end: number) => {
    for (; at < end; at++) {
      if (text[at] === "{") {
        const name = HOLDER.exec(text.slice(Math.max(0, at - HOLDER_CHARS), at))?.[1] ?? null;
        open.push({ scope: object(name, top().scope), before: top().last, last: null });
      } else if (text[at] === "}") {
        const closed = open.pop();
        if (open.length === 0) open.push({ scope: object(null), before: null, last: null });
        top().last = closed?.scope ?? null;
      }
    }
  };
  const scopes = fields.map((field) => {
    readTo(field.index ?? 0);
    at = (field.index ?? 0) + field[0].length;
    top().scope.keys.push(field[2]);
    return top().scope;
  });
  readTo(text.length);
  for (const { scope, before } of open) if (before) scope.keys.push(...before.keys);
  return scopes;
}

function fieldsInText(text: string, types: ReadonlySet<PiiType>): PiiFinding[] {
  const out: PiiFinding[] = [];
  if (!text.includes('"') || !text.includes(":")) return out;
  const fields = [...text.matchAll(FIELD_IN_TEXT)];
  const scopes = objectsInText(text, fields);
  for (const [i, match] of fields.entries()) {
    const value = match[3] ?? match[4];
    // `name` alone is read in whole JSON only.
    if (value === undefined || fieldName(match[2]) === "name") continue;
    const type = fieldType({
      text: value,
      key: match[2],
      scope: scopes[i],
      topLevel: false,
      // A number is a credential only when quoted: `"token": 1200` is a count.
      numeric: match[3] === undefined,
      identity: false,
    });
    if (!type || !types.has(type)) continue;
    const start = (match.index ?? 0) + match[0].indexOf(value, match[1].length);
    out.push({
      type,
      start,
      end: start + value.length,
      confidence: FIELD_CONFIDENCE,
      source: "key",
      rule: "FIELD_IN_TEXT",
      ...(scopes[i].parent === null || match[3] === undefined ? {} : { field: match[2] }),
    });
  }
  return out;
}

/**
 * Everything the rules find in one segment. The rules read the segment as `readable` shows it
 * (escapes decoded, full-width characters in their plain form), and each finding is given back
 * as the range of the raw text it came from.
 */
export function detectSegment(segment: Segment, policy: PiiPolicy): PiiFinding[] {
  const view = readable(segment.text);
  if (view === null) return detectText(segment, policy);
  return detectText({ ...segment, text: view.text }, policy).map((finding) => {
    const [start, end] = view.raw(finding.start, finding.end);
    return { ...finding, start, end };
  });
}

function detectText(segment: Segment, policy: PiiPolicy): PiiFinding[] {
  const { text } = segment;
  const out: PiiFinding[] = [];
  if (text.length === 0) return out;
  if (segment.asKey) {
    // The name of a field: only what has a shape of its own, with no word near it to go by.
    const hasDigit = /\d/.test(text);
    for (const rule of PII_RULES) {
      if (!policy.types.has(rule.type) || rule.needs || rule.confidence < SHAPED) continue;
      if (rule.digits && !hasDigit) continue;
      for (const finding of findWithRule(rule, segment, policy)) out.push(finding);
    }
    return out;
  }
  const named = fieldType(segment);
  if (named && policy.types.has(named)) {
    out.push({
      type: named,
      start: 0,
      end: text.length,
      confidence: FIELD_CONFIDENCE,
      source: "key",
      rule: "FIELD",
    });
  }
  // The project's own rules, before the numeric cut: a field it named counts with a number in it.
  if (policy.custom) for (const finding of findCustom(segment, policy.custom)) out.push(finding);
  const hasDigit = /\d/.test(text);
  for (const rule of PII_RULES) {
    if (!policy.types.has(rule.type)) continue;
    // A number is a count far more often than a value: only a check digit says otherwise (a card,
    // or a national number under a field name that says what it is).
    if (segment.numeric && rule.confidence !== CHECKED) continue;
    if (rule.digits && !hasDigit) continue;
    for (const finding of findWithRule(rule, segment, policy)) out.push(finding);
  }
  if (!segment.numeric) for (const finding of fieldsInText(text, policy.types)) out.push(finding);
  return out;
}

/** One answer per segment. A rule that throws fails its segment only. */
export function detectWithRules(segments: readonly Segment[], policy: PiiPolicy): Detection[] {
  return segments.map((segment) => {
    try {
      return detectSegment(segment, policy);
    } catch (error) {
      return { error };
    }
  });
}

export const ruleDetector: PiiDetector = { id: "rules", detect: detectWithRules };
