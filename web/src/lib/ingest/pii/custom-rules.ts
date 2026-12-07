import { RE2JS } from "re2js";
import { FIELD_IN_TEXT, fieldName } from "@/lib/ingest/pii/rules/field-names";
import {
  CUSTOM_TYPE,
  type CustomMatcher,
  type PiiFinding,
  REDACTION_FAILED,
  type Segment,
} from "@/lib/ingest/pii/types";

export type { CustomMatcher };

/**
 * A project's own rules, on top of the built-in ones. Safe for the browser: the settings preview
 * runs them as ingest does.
 *
 * No code, and no pattern that can stall ingest: a rule is a list of plain values, or of patterns
 * that run on RE2 (`re2js`), whose time grows only with the length of the text. Four kinds:
 *
 * - `fields`: the whole value of a field with one of these names is masked. A name matches in
 *   every spelling (`policyNumber`, `policy-number`, `claim.policy_number`); `*_policy_id` matches
 *   the end of a name.
 * - `terms`: these words and phrases are masked wherever they stand, as whole words, in any case.
 * - `allow`: these exact values stay readable, even when a built-in rule finds them.
 * - `patterns`: what these regular expressions (RE2 syntax) match is masked. RE2 has no
 *   backreference and no lookahead; that is what keeps it linear. A pattern that starts with fixed
 *   text (`rtl_[0-9]{12}`) costs about nothing; one that starts with a class costs about 0.1 s a
 *   megabyte. `CUSTOM_LIMITS.patterns` bounds the sum.
 *
 * The label of a rule is its mask: `[POLICY_NUMBER]`.
 */

export const CUSTOM_RULE_KINDS = ["fields", "terms", "allow", "patterns"] as const;
export type CustomRuleKind = (typeof CUSTOM_RULE_KINDS)[number];

export type PiiCustomRule =
  | { kind: "fields" | "terms" | "patterns"; label: string; values: string[] }
  | { kind: "allow"; values: string[] };

export const CUSTOM_LIMITS = {
  rules: 50,
  values: 500,
  valueChars: 100,
  labelChars: 32,
  /** All values of all rules together, in UTF-8 bytes. */
  totalBytes: 64 * 1024,
  /** Words in one phrase. */
  phraseWords: 8,
  /** Patterns of all rules together: each one is a pass over every text. */
  patterns: 10,
  patternChars: 200,
  /** Matches of one pattern in one text; past it, the rest of the text is not searched. */
  patternMatches: 1000,
} as const;

/**
 * Labels Ratel writes for its own reasons. A built-in type's label (`API_KEY`) is free to reuse:
 * a project's own rule is still counted as `CUSTOM`, whatever its mask says.
 */
const RESERVED_LABELS: ReadonlySet<string> = new Set([REDACTION_FAILED.slice(1, -1), CUSTOM_TYPE]);

/** What is wrong with a rule's label, or null. */
export function labelProblem(label: unknown): string | null {
  if (typeof label !== "string" || !LABEL.test(label) || label.length > CUSTOM_LIMITS.labelChars) {
    return `The label must be capital letters, digits and _, up to ${CUSTOM_LIMITS.labelChars} characters, starting with a letter.`;
  }
  return RESERVED_LABELS.has(label) ? `${label} is reserved: Ratel writes it itself.` : null;
}

const LABEL = /^[A-Z][A-Z0-9_]*$/;
const FIELD_NAME = /^\*?[\p{L}\p{N}_.\- ]+$/u;
/** A word: a run of letters and digits. Everything else is between words. */
const WORD = /[\p{L}\p{N}]+/gu;
/** What may stand between two words of a phrase: `Project Falcon`, `Project-Falcon`. */
const JOINT = /^[\s\-_.'’/]{1,3}$/;

export type CheckedRules = { ok: true; rules: PiiCustomRule[] } | { ok: false; error: string };

const wordsOf = (text: string) => text.toLowerCase().match(WORD) ?? [];
/** Spaces and case do not make a different value. */
const sameValue = (text: string) => text.trim().replace(/\s+/g, " ").toLowerCase();

/** A pattern compiled on RE2, or null when it does not compile. */
function compilePattern(text: string): RE2JS | null {
  try {
    return RE2JS.compile(text);
  } catch {
    return null;
  }
}

/** What is wrong with a pattern, or null: it must compile on RE2 and must not match empty text. */
export function patternProblem(text: string): string | null {
  let pattern: RE2JS;
  try {
    pattern = RE2JS.compile(text);
  } catch (error) {
    const why = error instanceof Error ? error.message : "";
    return `"${text}" is not a pattern Ratel can run${why ? ` (${why})` : ""}. Patterns use RE2 syntax: no backreferences or lookaheads.`;
  }
  if (pattern.matcher("").find())
    return `"${text}" matches empty text, so it would mask nothing useful.`;
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** One rule, or what is wrong with it. `n` is its place in the list, for the message. */
function checkRule(raw: unknown, n: number): PiiCustomRule | string {
  const where = `Rule ${n}`;
  if (!isRecord(raw)) return `${where} is invalid.`;
  const kind = raw.kind;
  if (typeof kind !== "string" || !(CUSTOM_RULE_KINDS as readonly string[]).includes(kind)) {
    return `${where}: the kind must be one of ${CUSTOM_RULE_KINDS.join(", ")}.`;
  }
  const allowed = kind === "allow" ? ["kind", "values"] : ["kind", "label", "values"];
  if (Object.keys(raw).some((key) => !allowed.includes(key))) return `${where} is invalid.`;
  if (!Array.isArray(raw.values) || raw.values.some((value) => typeof value !== "string")) {
    return `${where}: the values must be a list of text.`;
  }
  const values: string[] = [];
  const seen = new Set<string>();
  for (const value of raw.values as string[]) {
    const text = value.trim();
    // A pattern is itself: `\d` and `\D` are not one value in two spellings.
    const same = kind === "patterns" ? text : sameValue(text);
    if (text === "" || seen.has(same)) continue;
    const most = kind === "patterns" ? CUSTOM_LIMITS.patternChars : CUSTOM_LIMITS.valueChars;
    if (text.length > most) return `${where}: a value is longer than ${most} characters.`;
    if (kind === "patterns") {
      const wrong = patternProblem(text);
      if (wrong) return `${where}: ${wrong}`;
    }
    if (
      kind === "fields" &&
      (!FIELD_NAME.test(text) || fieldName(text.replace(/^\*/, "")) === "")
    ) {
      return `${where}: "${text}" is not a field name.`;
    }
    if (kind === "terms") {
      const words = wordsOf(text);
      if (words.join("").length < 2)
        return `${where}: "${text}" needs at least two letters or digits.`;
      if (words.length > CUSTOM_LIMITS.phraseWords) {
        return `${where}: "${text}" has more than ${CUSTOM_LIMITS.phraseWords} words.`;
      }
    }
    seen.add(same);
    values.push(text);
  }
  if (values.length === 0) return `${where} needs at least one value.`;
  if (values.length > CUSTOM_LIMITS.values) {
    return `${where} has more than ${CUSTOM_LIMITS.values} values.`;
  }
  if (kind === "allow") return { kind, values };
  const label = raw.label;
  const wrong = labelProblem(label);
  if (wrong) return `${where}: ${wrong.charAt(0).toLowerCase()}${wrong.slice(1)}`;
  return { kind: kind as "fields" | "terms" | "patterns", label: label as string, values };
}

/** What the page sends, checked. Values are trimmed; blank and repeated ones are dropped. */
export function checkCustomRules(raw: unknown): CheckedRules {
  if (!Array.isArray(raw)) return { ok: false, error: "The rules must be a list." };
  if (raw.length > CUSTOM_LIMITS.rules) {
    return { ok: false, error: `A project has at most ${CUSTOM_LIMITS.rules} rules.` };
  }
  const rules: PiiCustomRule[] = [];
  const labels = new Set<string>();
  for (const [i, item] of raw.entries()) {
    const rule = checkRule(item, i + 1);
    if (typeof rule === "string") return { ok: false, error: rule };
    if (rule.kind !== "allow") {
      // One label may hold words, field names and patterns: a rule of each kind.
      const key = `${rule.kind}:${rule.label}`;
      if (labels.has(key))
        return { ok: false, error: `The label ${rule.label} is used twice for one kind.` };
      labels.add(key);
    }
    rules.push(rule);
  }
  const patterns = rules.filter((rule) => rule.kind === "patterns").flatMap((rule) => rule.values);
  if (patterns.length > CUSTOM_LIMITS.patterns) {
    return { ok: false, error: `A project has at most ${CUSTOM_LIMITS.patterns} patterns.` };
  }
  const bytes = new TextEncoder().encode(rules.flatMap((rule) => rule.values).join("\n")).length;
  if (bytes > CUSTOM_LIMITS.totalBytes) {
    return {
      ok: false,
      error: `The rules hold more than ${CUSTOM_LIMITS.totalBytes / 1024} KB of values.`,
    };
  }
  return { ok: true, rules };
}

/** A stored list, read without trust: a rule that a later version would refuse is dropped. */
export function readCustomRules(raw: unknown): PiiCustomRule[] {
  if (!Array.isArray(raw)) return [];
  const rules: PiiCustomRule[] = [];
  for (const [i, item] of raw.entries()) {
    const rule = checkRule(item, i + 1);
    if (typeof rule !== "string") rules.push(rule);
  }
  // A list stored before a limit was lowered keeps its first patterns only.
  let patterns = 0;
  return rules.slice(0, CUSTOM_LIMITS.rules).flatMap((rule) => {
    if (rule.kind !== "patterns") return [rule];
    const room = CUSTOM_LIMITS.patterns - patterns;
    if (room <= 0) return [];
    patterns += Math.min(room, rule.values.length);
    return [{ ...rule, values: rule.values.slice(0, room) }];
  });
}

export function compileCustomRules(rules: readonly PiiCustomRule[]): CustomMatcher | null {
  if (rules.length === 0) return null;
  const matcher: CustomMatcher = {
    fields: new Map(),
    endings: [],
    terms: new Map(),
    allow: new Set(),
    patterns: [],
  };
  for (const rule of rules) {
    if (rule.kind === "allow") {
      for (const value of rule.values) matcher.allow.add(sameValue(value));
      continue;
    }
    if (rule.kind === "patterns") {
      for (const value of rule.values) {
        const pattern = compilePattern(value);
        if (pattern) matcher.patterns.push({ pattern, label: rule.label });
      }
      continue;
    }
    for (const value of rule.values) {
      if (rule.kind === "fields") {
        const name = fieldName(value.replace(/^\*/, ""));
        if (!name) continue;
        if (value.startsWith("*")) matcher.endings.push([name, rule.label]);
        else if (!matcher.fields.has(name)) matcher.fields.set(name, rule.label);
        continue;
      }
      const words = wordsOf(value);
      const [first] = words;
      if (first === undefined) continue;
      const list = matcher.terms.get(first) ?? [];
      list.push({ words, label: rule.label });
      matcher.terms.set(first, list);
    }
  }
  for (const list of matcher.terms.values()) list.sort((a, b) => b.words.length - a.words.length);
  return matcher;
}

const hasFieldRules = (matcher: CustomMatcher) =>
  matcher.fields.size > 0 || matcher.endings.length > 0;

/** The label a field rule gives this field, or null. */
function fieldLabel(key: string, matcher: CustomMatcher): string | null {
  const name = fieldName(key);
  if (!name) return null;
  const exact = matcher.fields.get(name);
  if (exact) return exact;
  for (const [ending, label] of matcher.endings) {
    if (name === ending || name.endsWith(`_${ending}`)) return label;
  }
  return null;
}

/** A value that says nothing, or one redaction already wrote. */
const NOTHING = /^(?:|\[[A-Z][A-Z0-9_]*\])$/;

/** What a project's rules find in one segment. */
export function findCustom(segment: Segment, matcher: CustomMatcher): PiiFinding[] {
  const { text } = segment;
  const out: PiiFinding[] = [];
  if (segment.key !== null && hasFieldRules(matcher)) {
    const label = fieldLabel(segment.key, matcher);
    if (label && !NOTHING.test(text.trim())) {
      out.push({
        type: CUSTOM_TYPE,
        label,
        start: 0,
        end: text.length,
        confidence: 1,
        source: "key",
        rule: "CUSTOM_FIELD",
      });
      return out;
    }
  }
  for (const { pattern, label } of matcher.patterns) {
    const found = pattern.matcher(text);
    for (let n = 0; n < CUSTOM_LIMITS.patternMatches && found.find(); n++) {
      const [start, end] = [found.start(), found.end()];
      if (end <= start) continue;
      out.push({
        type: CUSTOM_TYPE,
        label,
        start,
        end,
        confidence: 1,
        source: "rule",
        rule: "CUSTOM_PATTERN",
      });
    }
  }
  if (segment.numeric) return out;
  if (hasFieldRules(matcher) && text.includes('"') && text.includes(":")) {
    // `"policy_number": "PX-1"` in text that is not JSON as a whole.
    for (const match of text.matchAll(FIELD_IN_TEXT)) {
      const value = match[3] ?? match[4];
      if (value === undefined || NOTHING.test(value.trim())) continue;
      const label = fieldLabel(match[2] ?? "", matcher);
      if (!label) continue;
      const start = (match.index ?? 0) + match[0].indexOf(value, (match[1] ?? "").length);
      out.push({
        type: CUSTOM_TYPE,
        label,
        start,
        end: start + value.length,
        confidence: 1,
        source: "key",
        rule: "CUSTOM_FIELD_IN_TEXT",
      });
    }
  }
  if (matcher.terms.size === 0) return out;
  const words = [...text.matchAll(WORD)].map((match) => ({
    word: match[0].toLowerCase(),
    start: match.index ?? 0,
    end: (match.index ?? 0) + match[0].length,
  }));
  for (let i = 0; i < words.length; i++) {
    const phrases = matcher.terms.get(words[i].word);
    if (!phrases) continue;
    const hit = phrases.find(({ words: wanted }) =>
      wanted.every((word, k) => {
        const at = words[i + k];
        if (!at || at.word !== word) return false;
        return k === 0 || JOINT.test(text.slice(words[i + k - 1].end, at.start));
      }),
    );
    if (!hit) continue;
    const last = words[i + hit.words.length - 1];
    out.push({
      type: CUSTOM_TYPE,
      label: hit.label,
      start: words[i].start,
      end: last.end,
      confidence: 1,
      source: "rule",
      rule: "CUSTOM_TERM",
    });
    i += hit.words.length - 1;
  }
  return out;
}

/** Whether a found value is one the project keeps readable. */
export function isAllowed(value: string, matcher: CustomMatcher | null | undefined): boolean {
  return matcher ? matcher.allow.size > 0 && matcher.allow.has(sameValue(value)) : false;
}
