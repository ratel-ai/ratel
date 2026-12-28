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
  checkCustomRules,
  type PiiCustomRule,
  patternProblem,
} from "@/lib/ingest/pii/custom-rules";
import { overridesFor, type PiiSelection, policyOf, selectedTypes } from "@/lib/ingest/pii/presets";
import { type PreviewPart, previewRedaction } from "@/lib/ingest/pii/redact";
import { isKnownField } from "@/lib/ingest/pii/rules/field-names";
import { type PiiSettings, PROJECT_MASK_STYLE } from "@/lib/ingest/pii/settings";
import { CUSTOM_TYPE } from "@/lib/ingest/pii/types";

/**
 * What the Privacy tab of a project's Settings says and shows. Safe for the browser: the page
 * runs the rules of ingest on the text the reader types, and that text never leaves the page.
 *
 * The words are constants because they are a promise about customers' data: a test reads them.
 */

export const PII_SWITCH_LABEL = "Redact personal data before it is stored";

export const PII_FIELD_ONLY = "Structured fields only";
export const PII_FIELD_AND_INTRO = 'Only fields and "my name is"';
/** Before the types: what stays readable, and what cannot be undone. */
export const PII_LIMITS_NOTE = [
  "Masking is permanent. Ratel keeps no copy of the original, and data that is already stored does not change.",
  "Names in other sentences stay readable, like “Ana wants a refund”. Ratel finds a name in a field, like first_name, and after “my name is”. Add your own rule for a name you must hide.",
] as const;
export const PII_READ_ONLY = "Only organization admins can change PII Redaction.";

/** Under the preview: what the code in a mask is for. */
export const PII_CODE_NOTE =
  "The same value always gets the same code, so you can follow one person without seeing who it is. The codes here are examples: stored codes differ. Keys, passwords, card numbers, birth dates and government IDs get no code.";

/** A stored choice as the page shows and saves it: always with the one style of a project. */
export function pageSettings(settings: PiiSettings): PiiSettings {
  return { ...settings, maskStyle: PROJECT_MASK_STYLE };
}

/** A fixed salt: a project's own salt stays on the server, so the codes here are not the stored ones. */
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

/** What the page saves: the template with the reader's switches. */
export function settingsOfPage(state: PageState): PiiSettings {
  const { preset } = state.selection;
  return {
    enabled: state.enabled,
    preset,
    overrides: overridesFor(preset, selectedTypes(state.selection)),
    maskStyle: PROJECT_MASK_STYLE,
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
    style: PROJECT_MASK_STYLE,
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

/* Your rules: a project's own words, field names, patterns and never-mask values. */

export const RULES_TITLE = "Your rules";
export const RULES_EMPTY = "No rules yet.";

/** What a rule is. Shown above the list. */
export const RULES_PLAIN =
  "A rule masks what you write, under a label of your own. Write one value per line: a word or phrase, a field name, or a pattern (regex). Ratel tells which each line is, and you can change it. When a line could be a field name or a word, Ratel asks you.";

/** What one line of a masking rule is. Stored as the rule kind of the same name. */
export type ValueKind = "terms" | "fields" | "patterns";

export interface ValueKindInfo {
  value: ValueKind;
  /** One line's kind, for its picker. */
  label: string;
  /** Several lines of the kind, for a rule's row. */
  plural: string;
  /** What a line of this kind masks. */
  note: string;
  /** How Ratel tells a line is of this kind. */
  tells: string;
  example: { value: string; before: string; after: string };
}

export const VALUE_KINDS: readonly ValueKindInfo[] = [
  {
    value: "terms",
    label: "Word or phrase",
    plural: "Words",
    note: "Masked wherever it is, as whole words, in any case.",
    tells:
      "Any line that is not a field name or a pattern. Ratel asks about one that could be both, like full name.",
    example: {
      value: "Project Falcon",
      before: "Ship Project Falcon today",
      after: "Ship [PROJECT_3f9a1c] today",
    },
  },
  {
    value: "fields",
    label: "Field name",
    plural: "Field names",
    note: "The whole value of a field with this name is masked, in JSON or in text. Any spelling counts: policy_number is also policyNumber. *_policy_id matches the end of a name.",
    tells: "One name with _ or . between its words, in camelCase, or with a leading *.",
    example: {
      value: "policy_number",
      before: '{"policy_number": "PN-88213"}',
      after: '{"policy_number": "[POLICY_NUMBER_b81d02]"}',
    },
  },
  {
    value: "patterns",
    label: "Pattern (regex)",
    plural: "Patterns",
    note: `What it matches is masked. RE2 syntax, case-sensitive: start with (?i) to ignore case. No backreferences or lookaheads. Up to ${CUSTOM_LIMITS.patternChars} characters, ${CUSTOM_LIMITS.patterns} per project.`,
    tells: "A line with regex signs: [0-9], \\d, .*, {12}, ^ or $.",
    example: {
      value: "rtl_[0-9]{12}",
      before: "Account rtl_204816390527 is late",
      after: "Account [ACCOUNT_ID_7c44ae] is late",
    },
  },
];

export const NEVER_MASK = {
  label: "Never mask",
  note: "Exact values that stay readable, even when Ratel finds them.",
  example: {
    value: "support@acme.example",
    before: "Write to support@acme.example",
    after: "Write to support@acme.example",
  },
} as const;

const kindInfo = (kind: ValueKind) =>
  VALUE_KINDS.find((item) => item.value === kind) as ValueKindInfo;

/** Signs that a value is a regular expression. */
const PATTERN_SIGNS = [
  /\\[dDwWsSbB]/, // \d, \w, \s, \b
  /\.[*+?]/, // .*, .+, .?
  /\[[^\]]*\]/, // [0-9], [A-Z]
  /\{\d+(?:,\d*)?\}/, // {4}, {2,5}
  /^\^|\$$/, // ^ at the start, $ at the end
  /\(\?|\([^)]*\|[^)]*\)/, // (?:…), (a|b)
  /\[|\\/, // a class or an escape, even one not closed yet: rtl_[0-9
];

/**
 * `policy_number`, `claim.policy_number`, `policyNumber`, `*_policy_id`: one name, no spaces.
 * Lowercase words joined by `_` or `.`, or camelCase whose first word has two letters or more. A
 * name of a product or a company is a word: `iPhone`, `eBay`, `Acme_Corp`, `Project.Falcon`.
 */
const FIELD_LIKE = [
  /^\*[\w.-]+$/,
  /^[a-z][a-z0-9]*(?:[_.][a-z][A-Za-z0-9]*)+$/,
  /^[a-z][a-z0-9]+(?:[A-Z][a-z0-9]+)+$/,
];

/** The first value that looks like a pattern (regex), or null. */
export function patternIn(values: readonly string[]): string | null {
  return values.find((value) => PATTERN_SIGNS.some((sign) => sign.test(value.trim()))) ?? null;
}

/** What a line most likely is: a pattern, a field name, or else a word or phrase. */
export function kindOfValue(value: string): ValueKind {
  const text = value.trim();
  if (patternIn([text]) !== null) return "patterns";
  if (FIELD_LIKE.some((shape) => shape.test(text))) return "fields";
  return "terms";
}

/** One to three plain words in lower case: `mobile`, `policy number`. */
const PLAIN_WORDS = /^[a-z]+(?:[ -][a-z]+){0,2}$/;

/**
 * Whether a line reads as a word and could as well be the name of a field: `full name`, `mobile`,
 * `Email`. A wrong guess leaves the values of the field readable, so the editor asks.
 */
export function couldBeField(value: string): boolean {
  const text = value.trim();
  if (kindOfValue(text) !== "terms") return false;
  return PLAIN_WORDS.test(text) || (/^[A-Za-z][\w -]*$/.test(text) && isKnownField(text));
}

/** Fixed text at the start lets RE2 skip ahead; a class or a flag there makes it read every character. */
const FIXED_START = /^(?:\\b)?[\p{L}\p{N}_\-#@:]{2}/u;

/** A hint for a pattern that does not start with fixed text, or null. */
export function patternSpeedHint(pattern: string): string | null {
  const text = pattern.trim();
  return text && !FIXED_START.test(text)
    ? "It does not start with fixed text, so it reads every character. It works; a pattern that starts with fixed text, like rtl_, runs many times faster."
    : null;
}

export type RuleAction = "mask" | "allow";

/** A rule as the editor holds it: the values as lines, and the kinds the reader chose by hand. */
export interface RuleDraft {
  action: RuleAction;
  label: string;
  values: string;
  /** A line's kind where the reader changed what Ratel told or answered it, by the trimmed line. */
  kinds: Readonly<Record<string, ValueKind>>;
}

export const NEW_RULE: RuleDraft = { action: "mask", label: "", values: "", kinds: {} };

export interface DraftLine {
  value: string;
  /** Null while the reader has not said which of two it is (`ask`). */
  kind: ValueKind | null;
  /** What Ratel told: `kind` differs when the reader changed it. */
  told: ValueKind;
  /** The line could be a field name or a word, and the reader has not said which. */
  ask: boolean;
  /** Why the line cannot be used, or null. */
  problem: string | null;
  /** A pattern that will run slowly, or null. */
  hint: string | null;
}

function linesOf(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const line of text.split("\n")) {
    const value = line.trim();
    if (value === "" || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

/** Each line of a masking draft, with its kind. */
export function draftLines(draft: RuleDraft): DraftLine[] {
  return linesOf(draft.values).map((value) => {
    const told = kindOfValue(value);
    const ask = draft.kinds[value] === undefined && couldBeField(value);
    const kind = ask ? null : (draft.kinds[value] ?? told);
    return {
      value,
      kind,
      told,
      ask,
      problem: kind === "patterns" ? patternProblem(value) : null,
      hint: kind === "patterns" ? patternSpeedHint(value) : null,
    };
  });
}

/** What the editor asks about a line that could be both. */
export const askLine = (value: string) => `Is “${value}” a field name or a word?`;

/** The answers, with what each one masks. */
export const LINE_ANSWERS: readonly { kind: ValueKind; label: string; note: string }[] = [
  { kind: "fields", label: "Field name", note: "hides the whole value of each field named this" },
  { kind: "terms", label: "Word or phrase", note: "hides these words in all text" },
];

/** The first line of a masking draft that waits for an answer, or null. */
function unanswered(draft: RuleDraft): string | null {
  if (draft.action === "allow") return null;
  return draftLines(draft).find((line) => line.ask)?.value ?? null;
}

const unansweredProblem = (value: string) =>
  `"${value}" is a field name or a word: say which one first.`;

/*
 * The editor is the line table: a reader adds a value in its last row, changes one in place, or
 * removes one. A value is read (word, field name or pattern) once it is in the table, not while
 * it is typed.
 */

function withValues(draft: RuleDraft, values: readonly string[]): RuleDraft {
  const kept = new Set(values);
  const kinds = Object.fromEntries(
    Object.entries(draft.kinds).filter(([value]) => kept.has(value)),
  );
  return { ...draft, values: values.join("\n"), kinds };
}

/** The draft with values added at the end: a pasted text adds one value per line. */
export function withLines(draft: RuleDraft, text: string): RuleDraft {
  return withValues(draft, linesOf(`${draft.values}\n${text}`));
}

/** Why a value cannot replace `from`, or null: it is already a value of the rule. */
export function lineValueProblem(draft: RuleDraft, from: string, to: string): string | null {
  const value = to.trim();
  if (value === "" || value === from) return null;
  return linesOf(draft.values).includes(value) ? `${value} is already a value of this rule.` : null;
}

/**
 * The draft with one value changed in place; an empty value removes it. A value that is already
 * in the rule changes nothing (`lineValueProblem` says why). The line keeps a kind the reader
 * chose for it; an answer about a value that could be both was about that value, and goes with it.
 */
export function withLineValue(draft: RuleDraft, from: string, to: string): RuleDraft {
  const value = to.trim();
  const lines = linesOf(draft.values);
  if (value === from) return draft;
  if (value === "") return withoutLine(draft, from);
  if (lines.includes(value)) return draft;
  const changed = withValues(
    draft,
    lines.map((line) => (line === from ? value : line)),
  );
  const chosen = draft.kinds[from];
  return chosen === undefined || couldBeField(from)
    ? changed
    : withLineKind(changed, value, chosen);
}

/** The draft without one value. */
export function withoutLine(draft: RuleDraft, value: string): RuleDraft {
  return withValues(
    draft,
    linesOf(draft.values).filter((line) => line !== value),
  );
}

/** The draft with one line's kind changed by hand. */
export function withLineKind(draft: RuleDraft, value: string, kind: ValueKind): RuleDraft {
  const kinds = { ...draft.kinds };
  if (kind === kindOfValue(value) && !couldBeField(value)) delete kinds[value];
  else kinds[value] = kind;
  return { ...draft, kinds };
}

/** A label typed as `policy number` is `POLICY_NUMBER`. */
export function labelOf(text: string): string {
  return text
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

const KIND_ORDER: readonly ValueKind[] = ["terms", "fields", "patterns"];

/** The stored rules a draft makes: one per kind its lines hold, all under its label. */
function rulesOfDraft(draft: RuleDraft): unknown[] {
  if (draft.action === "allow") return [{ kind: "allow", values: linesOf(draft.values) }];
  const label = labelOf(draft.label);
  const lines = draftLines(draft);
  if (lines.length === 0) return [{ kind: "terms", label, values: [] }];
  return KIND_ORDER.flatMap((kind) => {
    const values = lines.filter((line) => line.kind === kind).map((line) => line.value);
    return values.length > 0 ? [{ kind, label, values }] : [];
  });
}

/** One row of the list: a never-mask rule, or every masking rule under one label. */
export interface RuleRow {
  action: RuleAction;
  label: string | null;
  /** The stored rules the row holds, by their place in the list. */
  indices: number[];
  values: { value: string; kind: ValueKind | "allow" }[];
}

export function ruleRows(rules: readonly PiiCustomRule[]): RuleRow[] {
  const rows: RuleRow[] = [];
  const byLabel = new Map<string, RuleRow>();
  for (const [index, rule] of rules.entries()) {
    if (rule.kind === "allow") {
      rows.push({
        action: "allow",
        label: null,
        indices: [index],
        values: rule.values.map((value) => ({ value, kind: "allow" as const })),
      });
      continue;
    }
    let row = byLabel.get(rule.label);
    if (!row) {
      row = { action: "mask", label: rule.label, indices: [], values: [] };
      byLabel.set(rule.label, row);
      rows.push(row);
    }
    row.indices.push(index);
    for (const value of rule.values) row.values.push({ value, kind: rule.kind });
  }
  return rows;
}

/** A row as the editor holds it: a line's kind is kept where Ratel would tell another, or ask. */
export function draftOfRow(row: RuleRow): RuleDraft {
  const kinds: Record<string, ValueKind> = {};
  for (const { value, kind } of row.values) {
    if (kind !== "allow" && (kind !== kindOfValue(value) || couldBeField(value)))
      kinds[value] = kind;
  }
  return {
    action: row.action,
    label: row.label ?? "",
    values: row.values.map(({ value }) => value).join("\n"),
    kinds,
  };
}

export type RulesChange = { ok: true; rules: PiiCustomRule[] } | { ok: false; error: string };

/** The list with a draft added (`row` null) or put in place of a row, checked as Save checks. */
export function withRule(
  rules: readonly PiiCustomRule[],
  row: number | null,
  draft: RuleDraft,
): RulesChange {
  const rows = ruleRows(rules);
  const replaced = row === null ? undefined : rows[row];
  const label = labelOf(draft.label);
  if (
    draft.action === "mask" &&
    label !== "" &&
    rows.some((other, at) => at !== row && other.label === label)
  ) {
    return { ok: false, error: `A rule labelled [${label}] exists. Edit it to add values.` };
  }
  const gone = new Set(replaced?.indices ?? []);
  const open = unanswered(draft);
  if (open !== null) return { ok: false, error: unansweredProblem(open) };
  const at = replaced ? Math.min(...replaced.indices) : rules.length;
  const kept: unknown[] = rules.filter((_, index) => !gone.has(index));
  // `at` is the first of the replaced rules, so no rule before it is gone.
  kept.splice(at, 0, ...rulesOfDraft(draft));
  const checked = checkCustomRules(kept);
  // The editor names the rule it shows; the place in the list says nothing there.
  return checked.ok ? checked : { ok: false, error: checked.error.replace(/^Rule \d+(: | )/, "") };
}

export function withoutRule(rules: readonly PiiCustomRule[], row: number): PiiCustomRule[] {
  const gone = new Set(ruleRows(rules)[row]?.indices ?? []);
  return rules.filter((_, index) => !gone.has(index));
}

/** One line about a row: its label, and its values by kind. */
export function ruleSummary(row: RuleRow): { title: string; detail: string } {
  const listed = (values: string[]) =>
    `${values.slice(0, 3).join(", ")}${values.length > 3 ? ` and ${values.length - 3} more` : ""}`;
  if (row.action === "allow") {
    return { title: NEVER_MASK.label, detail: listed(row.values.map(({ value }) => value)) };
  }
  const parts = KIND_ORDER.flatMap((kind) => {
    const values = row.values.filter((item) => item.kind === kind).map(({ value }) => value);
    return values.length > 0 ? [`${kindInfo(kind).plural}: ${listed(values)}`] : [];
  });
  return { title: `[${row.label}]`, detail: parts.join(" · ") };
}

/** How JSON names the kind of a line in `read_as`. */
const READ_AS: Record<ValueKind, string> = { terms: "word", fields: "field", patterns: "pattern" };
const KIND_OF_READ_AS: Record<string, ValueKind> = {
  word: "terms",
  field: "fields",
  pattern: "patterns",
  terms: "terms",
  fields: "fields",
  patterns: "patterns",
};

/** What the JSON editor says about its format. */
export const RULES_JSON_NOTE =
  'One entry per rule, as in Add rule: a label and its values. Ratel reads each value as a word, a field name or a pattern. To read a value another way, or to say what one that could be both is: "read_as": { "mobile": "field" }. A never-mask rule is { "never_mask": [ … ] }.';

/** One entry of the JSON: a rule as the editor writes it. */
type RuleJson =
  | { label: string; values: string[]; read_as?: Record<string, string> }
  | { never_mask: string[] };

function jsonOfRow(row: RuleRow): RuleJson {
  const values = row.values.map(({ value }) => value);
  if (row.action === "allow") return { never_mask: values };
  const readAs = Object.entries(draftOfRow(row).kinds).map(([value, kind]) => [
    value,
    READ_AS[kind],
  ]);
  return readAs.length > 0
    ? { label: row.label ?? "", values, read_as: Object.fromEntries(readAs) }
    : { label: row.label ?? "", values };
}

/**
 * The rules as JSON, to copy to another project or keep in a repository: one entry per rule as
 * the editor shows it, with no kind to write. Ratel reads each value as Add rule does.
 */
export function rulesJson(rules: readonly PiiCustomRule[]): string {
  return JSON.stringify({ rules: ruleRows(rules).map(jsonOfRow) }, null, 2);
}

const isTexts = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

/** One entry of pasted JSON as the stored rules it makes, read as the editor reads a draft. */
function rulesOfEntry(entry: unknown): RulesChange {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    return { ok: false, error: 'write a rule as { "label": "ACCOUNT_ID", "values": [ … ] }.' };
  }
  // The stored form (`kind`, `label`, `values`) is still read, so an older copy pastes as it is.
  if ("kind" in entry) return checkCustomRules([entry]);
  if ("never_mask" in entry) {
    const values = (entry as { never_mask: unknown }).never_mask;
    if (!isTexts(values)) return { ok: false, error: '"never_mask" is a list of texts.' };
    return checkCustomRules([{ kind: "allow", values: linesOf(values.join("\n")) }]);
  }
  const { label, values, read_as } = entry as Record<string, unknown>;
  if (typeof label !== "string" || label.trim() === "") {
    return { ok: false, error: 'needs a "label", like "ACCOUNT_ID".' };
  }
  if (!isTexts(values)) return { ok: false, error: '"values" is a list of texts.' };
  const kinds: Record<string, ValueKind> = {};
  if (read_as !== undefined) {
    if (!read_as || typeof read_as !== "object" || Array.isArray(read_as)) {
      return { ok: false, error: '"read_as" maps a value to "word", "field" or "pattern".' };
    }
    for (const [value, as] of Object.entries(read_as)) {
      const kind = typeof as === "string" ? KIND_OF_READ_AS[as] : undefined;
      if (!kind) return { ok: false, error: `read "${value}" as "word", "field" or "pattern".` };
      if (!values.some((item) => item.trim() === value.trim())) {
        return { ok: false, error: `"read_as" names "${value}", which is not in "values".` };
      }
      kinds[value.trim()] = kind;
    }
  }
  const draft: RuleDraft = { action: "mask", label, values: values.join("\n"), kinds };
  const open = unanswered(draft);
  if (open !== null) {
    const name = JSON.stringify(open);
    return {
      ok: false,
      error: `${name} is a field name or a word. Add "read_as": { ${name}: "field" } or "word".`,
    };
  }
  const broken = draftLines(draft).find((line) => line.problem);
  if (broken?.problem) return { ok: false, error: broken.problem };
  return checkCustomRules(rulesOfDraft(draft));
}

/**
 * Rules pasted as JSON: `{ "rules": [...] }` or the list alone. Each entry is read as Add rule
 * reads a rule; the whole list is then checked as Save checks it.
 */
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
  if (!Array.isArray(list)) return { ok: false, error: 'Write the rules as { "rules": [ … ] }.' };
  const stored: PiiCustomRule[] = [];
  for (const [index, entry] of list.entries()) {
    const one = rulesOfEntry(entry);
    if (!one.ok)
      return { ok: false, error: `Rule ${index + 1}: ${one.error.replace(/^Rule \d+(: | )/, "")}` };
    stored.push(...one.rules);
  }
  return checkCustomRules(stored);
}

/** Every value of the rules with how Ratel reads it: the JSON editor's read-out. */
export function rulesReadout(
  rules: readonly PiiCustomRule[],
): { title: string; values: { value: string; reads: string }[] }[] {
  return ruleRows(rules).map((row) => ({
    title: row.action === "allow" ? NEVER_MASK.label : `[${row.label}]`,
    values: row.values.map(({ value, kind }) => ({
      value,
      reads: kind === "allow" ? NEVER_MASK.label : kindInfo(kind).label,
    })),
  }));
}

/** What a draft rule does to a text, before it is added: the editor's test box. */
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
 * The draft run on the reader's text, as ingest would run it. A masking rule runs alone, so that
 * the result shows what the rule itself masks. A never-mask rule runs with the types the page has
 * on, and says how many values it keeps readable.
 */
export function testRule(draft: RuleDraft, text: string, selection: PiiSelection): RuleTest {
  const open = unanswered(draft);
  if (open !== null) return { ok: false, error: unansweredProblem(open) };
  const checked = checkCustomRules(rulesOfDraft(draft));
  if (!checked.ok) return { ok: false, error: checked.error.replace(/^Rule \d+(: | )/, "") };
  const rules = checked.rules;
  const run = (on: PiiSelection, with_: PiiCustomRule[]) =>
    previewRedaction(
      text,
      policyOf({ ...on, maskStyle: PROJECT_MASK_STYLE, rules: with_ }, PREVIEW_SALT),
    ).parts;
  if (draft.action === "allow") {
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

export const RULES_LIMIT_NOTE = `Up to ${CUSTOM_LIMITS.rules} rules: a label with words, field names and patterns counts once for each kind. ${CUSTOM_LIMITS.values} values a rule, ${CUSTOM_LIMITS.valueChars} characters a value (${CUSTOM_LIMITS.patternChars} for a pattern).`;

/** What a save leaves on the page: the settings now saved, the error to show, and the toast. */
export interface PageSave {
  saved: PiiSettings;
  error: string | null;
  toast: string | null;
}

/**
 * Saves what the page holds. A refused or failed save keeps the last saved settings, so the page
 * still has changes to save, and says why.
 */
export async function savePage(
  settings: PiiSettings,
  saved: PiiSettings,
  send: (settings: PiiSettings) => Promise<{ ok: true } | { ok: false; error: string }>,
): Promise<PageSave> {
  let result: { ok: true } | { ok: false; error: string };
  try {
    result = await send(settings);
  } catch {
    result = { ok: false, error: SAVE_FAILED };
  }
  if (!result.ok) return { saved, error: result.error, toast: null };
  return {
    saved: settings,
    error: null,
    toast: settings.enabled ? "PII Redaction is on" : "PII Redaction is off",
  };
}

export const SAVE_FAILED = "Could not save. Try again.";
