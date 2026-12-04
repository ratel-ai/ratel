import {
  PII_GROUPS,
  PII_TYPE_IDS,
  type PiiGroup,
  type PiiType,
  piiTypeInfo,
  piiTypesOf,
} from "@/lib/ingest/pii/catalogue";
import {
  CUSTOM_LIMITS,
  type CustomRuleKind,
  checkCustomRules,
  type PiiCustomRule,
} from "@/lib/ingest/pii/custom-rules";
import { overridesFor, type PiiSelection, policyOf, selectedTypes } from "@/lib/ingest/pii/presets";
import { type PreviewPart, previewRedaction } from "@/lib/ingest/pii/redact";
import type { PiiSettings } from "@/lib/ingest/pii/settings";
import { CUSTOM_TYPE } from "@/lib/ingest/pii/types";

/**
 * What the Privacy tab of a project's Settings says and shows. Safe for the browser: the page
 * runs the rules of ingest on the text the reader types, and that text never leaves the page.
 *
 * The words are constants because they are a promise about customers' data: a test reads them.
 */

export const PII_SWITCH_LABEL = "Redact personal data before it is stored";

/** The two limits a reader must know before they rely on it. */
export const PII_NEW_DATA_TITLE = "Applies to data received from now on";
export const PII_NEW_DATA_NOTE = "Data that is already stored stays as it is.";
export const PII_FREE_TEXT_NOTE =
  'Names are found in structured fields and after phrases like "my name is". Addresses and cities are found in structured fields only. Elsewhere in free text they are not detected yet.';

export const PII_FIELD_ONLY = "Structured fields only";
export const PII_FIELD_AND_INTRO = 'Fields and "my name is"';
export const PII_READ_ONLY = "Only organization admins can change PII Redaction.";

/**
 * The page offers one mask style: the value becomes the name of its type (`[EMAIL]`). The
 * pipeline also knows Partial and Hashed label; the page does not offer them.
 */
export const PAGE_MASK_STYLE = "label" as const;

/** A stored choice as the page shows and saves it: always with the label style. */
export function pageSettings(settings: PiiSettings): PiiSettings {
  return { ...settings, maskStyle: PAGE_MASK_STYLE };
}

/** A fixed salt: a project's own salt stays on the server. Label style does not use it. */
export const PREVIEW_SALT = "preview";

/** Made of parts, so that no scanner reads the sample as a leaked token. */
const SAMPLE_TOKEN = [
  "eyJhbGciOiJIUzI1NiJ9",
  "eyJzdWIiOiIxMjM0NTY3ODkwIn0",
  "dBjftJeZ4CVPmB92K27uhbUJU1p1r",
].join(".");

/** Made up: a user message, a tool result as JSON, and a header with a token. */
export const PREVIEW_SAMPLE = [
  "Hi, my name is Ana Rios. I am writing about order 48213.",
  "My email is ana.rios@example.com and my phone is +34 612 345 678.",
  "Please refund the card 4111 1111 1111 1111, exp 08/27, CVV 123.",
  "",
  "Tool result (find_customer):",
  JSON.stringify({
    first_name: "Ana",
    last_name: "Rios",
    address: "Calle Mayor 12",
    city: "Madrid",
    postal_code: "28013",
    iban: "ES91 2100 0418 4502 0005 1332",
    last_ip: "203.0.113.42",
    orders: 3,
  }),
  "",
  `Authorization: Bearer ${SAMPLE_TOKEN}`,
].join("\n");

/** What a masked value is, for its tooltip. */
export function markTitle(part: Pick<PreviewPart, "type" | "label">): string {
  if (!part.type) return "";
  return part.type === CUSTOM_TYPE ? `Your rule [${part.label}]` : piiTypeInfo(part.type).label;
}

/** What the page holds while the reader works. */
export interface PageState {
  enabled: boolean;
  /** The template, and the types the reader switched against it. */
  selection: PiiSelection;
  /** The project's own rules. */
  rules: PiiCustomRule[];
}

export function pageStateOf(settings: PiiSettings): PageState {
  return {
    enabled: settings.enabled,
    selection: { preset: settings.preset, overrides: settings.overrides },
    rules: settings.rules,
  };
}

/** What the page saves: the template with the reader's switches, with the label style. */
export function settingsOfPage(state: PageState): PiiSettings {
  const { preset } = state.selection;
  return {
    enabled: state.enabled,
    preset,
    overrides: overridesFor(preset, selectedTypes(state.selection)),
    maskStyle: PAGE_MASK_STYLE,
    rules: state.rules,
  };
}

/** Every switch dropped: the template as it is. */
export function resetTemplate<T extends PiiSelection>(settings: T): T {
  return { ...settings, overrides: {} };
}

/** Every type of a category switched on or off, kept as a difference from the template. */
export function withGroup<T extends PiiSelection>(settings: T, group: PiiGroup, on: boolean): T {
  const types = selectedTypes(settings);
  for (const type of piiTypesOf(group)) {
    if (on) types.add(type.id);
    else types.delete(type.id);
  }
  return { ...settings, overrides: overridesFor(settings.preset, types) };
}

/** One type switched on or off, kept as a difference from the template. */
export function withType<T extends PiiSelection>(settings: T, type: PiiType, on: boolean): T {
  const types = selectedTypes(settings);
  if (on) types.add(type);
  else types.delete(type);
  return { ...settings, overrides: overridesFor(settings.preset, types) };
}

export function sameSettings(a: PiiSettings, b: PiiSettings): boolean {
  if (a.enabled !== b.enabled) return false;
  if (JSON.stringify(a.rules) !== JSON.stringify(b.rules)) return false;
  const [left, right] = [selectedTypes(a), selectedTypes(b)];
  return left.size === right.size && [...left].every((type) => right.has(type));
}

/** The reader's text, cut where a value is masked; such a part has its original and its mask. */
export function previewOf(text: string, settings: PiiSettings): PreviewPart[] {
  return previewRedaction(text, policyOf(pageSettings(settings), PREVIEW_SALT)).parts;
}

export interface TypeRow {
  id: PiiType;
  label: string;
  checked: boolean;
  /** Found only as the value of a named field in phase 1. */
  fieldOnly: boolean;
  /** How the type is found when it is not by its shape anywhere in text: the row's badge. */
  badge: string | null;
  original: string;
  masked: string;
}

export interface TypeGroup {
  id: PiiGroup;
  label: string;
  /** Whether the category is on: every type of it, some, or none. */
  chosen: "all" | "some" | "none";
  types: TypeRow[];
}

const ONE_LINE = /\s*\n\s*/g;
const EXAMPLE_MAX = 44;

function oneLine(text: string): string {
  const flat = text.replace(ONE_LINE, " ");
  return flat.length > EXAMPLE_MAX ? `${flat.slice(0, EXAMPLE_MAX - 1)}…` : flat;
}

/**
 * The list of the page: every category, and every type under it, with its own example before and
 * after. The example is masked whether the type is on or off: it shows what switching it on does.
 */
export function typeGroups(settings: PiiSelection): TypeGroup[] {
  const chosen = selectedTypes(settings);
  const policy = {
    types: new Set(PII_TYPE_IDS),
    strict: false,
    style: PAGE_MASK_STYLE,
    salt: PREVIEW_SALT,
  };
  return PII_GROUPS.map((group) => {
    const types = piiTypesOf(group.id);
    const on = types.filter((type) => chosen.has(type.id)).length;
    return {
      id: group.id,
      label: group.label,
      chosen: on === 0 ? "none" : on === types.length ? "all" : "some",
      types: types.map((type) => ({
        id: type.id,
        label: type.label,
        checked: chosen.has(type.id),
        fieldOnly: type.found === "field",
        badge:
          type.found === "field"
            ? PII_FIELD_ONLY
            : type.found === "intro"
              ? PII_FIELD_AND_INTRO
              : null,
        original: oneLine(type.example),
        masked: oneLine(
          previewRedaction(type.example, policy)
            .parts.map((part) => part.text)
            .join(""),
        ),
      })),
    };
  });
}

/* Your rules: a project's own field names, words and never-mask values. */

export const RULES_TITLE = "Your rules";
export const RULES_EMPTY = "No rules yet.";

/** What a rule is: plain text, never a pattern. Shown above the list and in the editor. */
export const RULES_PLAIN =
  "A rule is a field name, a word, an exact value, or a pattern (regex). Write a regex under the kind Patterns: the other kinds match what you write as it is.";

export interface RuleKindInfo {
  value: CustomRuleKind;
  label: string;
  /** What the rule matches. */
  note: string;
  /** What to write, one per line. */
  format: string;
  /** A value to write, and a text it changes, before and after. */
  example: { value: string; before: string; after: string };
  /** Text the editor's test box starts with as its placeholder. */
  sample: string;
}

export const RULE_KINDS: readonly RuleKindInfo[] = [
  {
    value: "fields",
    label: "Field names",
    note: "Masks the whole value of a field with this name, in JSON or in text.",
    format:
      "A field name, as written. Any spelling counts: policy_number is also policyNumber. Start with * to match the end of a name: *_policy_id.",
    example: {
      value: "policy_number",
      before: '{"policy_number": "PN-88213"}',
      after: '{"policy_number": "[POLICY_NUMBER]"}',
    },
    sample: '{"policy_number": "PN-88213", "status": "open"}',
  },
  {
    value: "terms",
    label: "Words",
    note: "Masks this word or phrase wherever it is, as whole words, in any case.",
    format: "A word or a phrase, as written.",
    example: {
      value: "Project Falcon",
      before: "Ship Project Falcon today",
      after: "Ship [PROJECT] today",
    },
    sample: "Ship Project Falcon today",
  },
  {
    value: "allow",
    label: "Never mask",
    note: "Keeps this exact value readable, even when a rule of Ratel finds it.",
    format: "An exact value, as written.",
    example: {
      value: "support@acme.example",
      before: "Write to support@acme.example",
      after: "Write to support@acme.example",
    },
    sample: "Write to support@acme.example or ana.rios@example.com",
  },
  {
    value: "patterns",
    label: "Patterns",
    note: "Masks what this regular expression matches, wherever it is.",
    format: `A regular expression in RE2 syntax, up to ${CUSTOM_LIMITS.patternChars} characters, ${CUSTOM_LIMITS.patterns} per project. It is case-sensitive; start with (?i) to ignore case. No backreferences or lookaheads.`,
    example: {
      value: "rtl_[0-9]{12}",
      before: "Account rtl_204816390527 is late",
      after: "Account [ACCOUNT_ID] is late",
    },
    sample: "Account rtl_204816390527 is late",
  },
];

/** Signs that a value is a regular expression, which rules do not run. */
const PATTERN_SIGNS = [
  /\\[dDwWsSbB]/, // \d, \w, \s, \b
  /\.[*+?]/, // .*, .+, .?
  /\[[^\]]*\]/, // [0-9], [A-Z]
  /\{\d+(?:,\d*)?\}/, // {4}, {2,5}
  /^\^|\$$/, // ^ at the start, $ at the end
  /\(\?|\([^)]*\|[^)]*\)/, // (?:…), (a|b)
];

/** Fixed text at the start lets RE2 skip ahead; a class or a flag there makes it read every character. */
const FIXED_START = /^(?:\\b)?[\p{L}\p{N}_\-#@:]{2}/u;

/** A hint for a pattern that does not start with fixed text, or null. */
export function patternSpeedHint(kind: CustomRuleKind, values: readonly string[]): string | null {
  if (kind !== "patterns") return null;
  const slow = values
    .map((value) => value.trim())
    .find((value) => value && !FIXED_START.test(value));
  return slow
    ? `"${slow}" does not start with fixed text, so it reads every character. It works, but a pattern that starts with fixed text, like rtl_, runs many times faster.`
    : null;
}

/** A regex written under a kind that matches values as written, or null. */
export function misplacedPattern(kind: CustomRuleKind, values: readonly string[]): string | null {
  return kind === "patterns" ? null : patternIn(values);
}

/** The first value that looks like a pattern (regex), or null. */
export function patternIn(values: readonly string[]): string | null {
  return values.find((value) => PATTERN_SIGNS.some((sign) => sign.test(value.trim()))) ?? null;
}

export function patternRefused(value: string): string {
  return `"${value.trim()}" looks like a pattern (regex). This kind matches a value as written: choose the kind Patterns to use it as a regex.`;
}

/** A rule as the editor holds it: the values as lines of text. */
export interface RuleDraft {
  kind: CustomRuleKind;
  label: string;
  values: string;
}

export const NEW_RULE: RuleDraft = { kind: "fields", label: "", values: "" };

export function draftOf(rule: PiiCustomRule): RuleDraft {
  return {
    kind: rule.kind,
    label: rule.kind === "allow" ? "" : rule.label,
    values: rule.values.join("\n"),
  };
}

/** A label typed as `policy number` is `POLICY_NUMBER`. */
export function labelOf(text: string): string {
  return text
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function linesOf(text: string): string[] {
  return text.split("\n");
}

function ruleOfDraft(draft: RuleDraft): unknown {
  const values = linesOf(draft.values);
  return draft.kind === "allow"
    ? { kind: draft.kind, values }
    : { kind: draft.kind, label: labelOf(draft.label), values };
}

export type RulesChange = { ok: true; rules: PiiCustomRule[] } | { ok: false; error: string };

/** The list with one rule added (`index` null) or put in place of another, checked as Save checks. */
export function withRule(
  rules: readonly PiiCustomRule[],
  index: number | null,
  draft: RuleDraft,
): RulesChange {
  const pattern = misplacedPattern(draft.kind, linesOf(draft.values));
  if (pattern !== null) return { ok: false, error: patternRefused(pattern) };
  const next: unknown[] = [...rules];
  if (index === null) next.push(ruleOfDraft(draft));
  else next[index] = ruleOfDraft(draft);
  const checked = checkCustomRules(next);
  // The editor names the rule it shows; the place in the list says nothing there.
  return checked.ok ? checked : { ok: false, error: checked.error.replace(/^Rule \d+(: | )/, "") };
}

export function withoutRule(rules: readonly PiiCustomRule[], index: number): PiiCustomRule[] {
  return rules.filter((_, at) => at !== index);
}

/** One line about a rule, for its row. */
export function ruleSummary(rule: PiiCustomRule): { title: string; detail: string } {
  const kind = RULE_KINDS.find((item) => item.value === rule.kind)?.label ?? rule.kind;
  const shown = rule.values.slice(0, 3).join(", ");
  const more = rule.values.length > 3 ? ` and ${rule.values.length - 3} more` : "";
  return {
    title: rule.kind === "allow" ? kind : `[${rule.label}]`,
    detail: `${rule.kind === "allow" ? "" : `${kind}: `}${shown}${more}`,
  };
}

/** The rules as JSON, to copy to another project or keep in a repository. */
export function rulesJson(rules: readonly PiiCustomRule[]): string {
  return JSON.stringify({ rules }, null, 2);
}

/** Rules pasted as JSON: `{ "rules": [...] }` or the list alone. */
export function rulesOfJson(text: string): RulesChange {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: "The text is not JSON." };
  }
  const list =
    raw && typeof raw === "object" && !Array.isArray(raw) && "rules" in raw
      ? (raw as { rules: unknown }).rules
      : raw;
  // A pattern is named first: any other check would only say the value is wrong, not why.
  for (const [at, rule] of (Array.isArray(list) ? list : []).entries()) {
    const values: unknown =
      rule && typeof rule === "object" ? (rule as { values?: unknown }).values : null;
    const texts = Array.isArray(values)
      ? values.filter((v): v is string => typeof v === "string")
      : [];
    const kind = rule && typeof rule === "object" ? (rule as { kind?: unknown }).kind : null;
    const pattern = kind === "patterns" ? null : patternIn(texts);
    if (pattern !== null) return { ok: false, error: `Rule ${at + 1}: ${patternRefused(pattern)}` };
  }
  return checkCustomRules(list);
}

/** What one rule does to a text, before it is added: the editor's test box. */
export type RuleTest =
  | { ok: true; parts: PreviewPart[]; summary: string }
  | { ok: false; error: string };

function maskedCount(parts: readonly PreviewPart[]): number {
  return parts.filter((part) => part.type).length;
}

function valueCount(n: number): string {
  return n === 1 ? "1 value" : `${n} values`;
}

/**
 * The draft rule run on the reader's text, as ingest would run it. A field or word rule runs alone,
 * so that the result shows what the rule itself masks. A never-mask rule runs with the types the
 * page has on, and says how many values it keeps readable.
 */
export function testRule(draft: RuleDraft, text: string, selection: PiiSelection): RuleTest {
  const pattern = misplacedPattern(draft.kind, linesOf(draft.values));
  if (pattern !== null) return { ok: false, error: patternRefused(pattern) };
  const checked = checkCustomRules([ruleOfDraft(draft)]);
  if (!checked.ok) return { ok: false, error: checked.error.replace(/^Rule \d+(: | )/, "") };
  const rules = checked.rules;
  const run = (on: PiiSelection, with_: PiiCustomRule[]) =>
    previewRedaction(
      text,
      policyOf({ ...on, maskStyle: PAGE_MASK_STYLE, rules: with_ }, PREVIEW_SALT),
    ).parts;
  if (draft.kind === "allow") {
    const parts = run(selection, rules);
    const kept = maskedCount(run(selection, [])) - maskedCount(parts);
    return {
      ok: true,
      parts,
      summary:
        kept > 0
          ? `Keeps ${valueCount(kept)} readable that Ratel would mask.`
          : "Ratel masks nothing here that this rule keeps.",
    };
  }
  const alone = { preset: selection.preset, overrides: overridesFor(selection.preset, new Set()) };
  const parts = run(alone, rules);
  const count = maskedCount(parts);
  return {
    ok: true,
    parts,
    summary: count > 0 ? `Masks ${valueCount(count)}.` : "This rule masks nothing in this text.",
  };
}

export const RULES_LIMIT_NOTE = `Up to ${CUSTOM_LIMITS.rules} rules, ${CUSTOM_LIMITS.values} values each, ${CUSTOM_LIMITS.valueChars} characters a value.`;
