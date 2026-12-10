import { isPiiType, PII_TYPE_IDS, type PiiType } from "@/lib/ingest/pii/catalogue";
import { createCollector } from "@/lib/ingest/pii/collect";
import { detectWithRules } from "@/lib/ingest/pii/detect-rules";
import { mergeFindings } from "@/lib/ingest/pii/merge";
import { redactText } from "@/lib/ingest/pii/redact";
import type { PiiPolicy } from "@/lib/ingest/pii/types";

/**
 * How well the rules do on labelled text: precision and recall per PII type.
 *
 * A sample marks each personal value where it stands: `Write to {{EMAIL|ana@example.com}}`. The
 * marks are taken out before the rules see the text, and what the rules find is compared with
 * them by character range. `¦` in a sample is dropped first: it splits a made-up key so that no
 * scanner reads the file as a leak.
 *
 * A mark with `~` (`{{PERSON_NAME~|Ana Rios}}`) is a value that rules cannot find: a name or an
 * address in free text. It is counted on its own line, as what a model would add, and never
 * against the rules.
 *
 * - precision of a type: of the ranges found as that type, the share that is that type;
 * - recall of a type: of the values of that type, the share found as that type;
 * - masked: of the values, the share covered by a finding of any type. This is what a reader of
 *   the console sees, and the leak rate is its complement by characters.
 */

export interface LabeledSpan {
  type: PiiType;
  start: number;
  end: number;
  /** Beyond what rules can find. */
  beyond: boolean;
}

export interface LabeledSample {
  id: string;
  /** Where such text comes from: `tool_result_json`, `user_message`, … */
  shape: string;
  lang: string;
  text: string;
  spans: LabeledSpan[];
}

export interface RawSample {
  id: string;
  shape: string;
  lang: string;
  /** With marks. */
  text: string;
}

export interface FoundSpan {
  type: PiiType;
  start: number;
  end: number;
  rule: string;
}

const MARK = /\{\{([A-Z][A-Z0-9_]*)(~?)\|([^{}]*)\}\}/g;
const JOINT = /¦/g;

/** A sample without its marks, and where each marked value stands. */
export function parseSample(raw: RawSample): LabeledSample {
  const marked = raw.text.replace(JOINT, "");
  const spans: LabeledSpan[] = [];
  let text = "";
  let at = 0;
  for (const match of marked.matchAll(MARK)) {
    const index = match.index ?? 0;
    const type = match[1];
    if (!isPiiType(type)) throw new Error(`${raw.id}: unknown type ${type}`);
    text += marked.slice(at, index);
    spans.push({
      type,
      start: text.length,
      end: text.length + match[3].length,
      beyond: match[2] === "~",
    });
    text += match[3];
    at = index + match[0].length;
  }
  text += marked.slice(at);
  return { id: raw.id, shape: raw.shape, lang: raw.lang, text, spans };
}

/** The reverse of `parseSample`, without the joints. */
export function markSample(sample: LabeledSample): RawSample {
  let text = "";
  let at = 0;
  for (const span of [...sample.spans].sort((a, b) => a.start - b.start)) {
    text += `${sample.text.slice(at, span.start)}{{${span.type}${span.beyond ? "~" : ""}|${sample.text.slice(span.start, span.end)}}}`;
    at = span.end;
  }
  return {
    id: sample.id,
    shape: sample.shape,
    lang: sample.lang,
    text: text + sample.text.slice(at),
  };
}

/** A corpus file: one JSON sample per line. */
export function parseCorpus(jsonl: string): LabeledSample[] {
  return jsonl
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => parseSample(JSON.parse(line) as RawSample));
}

/** What the rules find in a text, as ranges of that text, also inside JSON in JSON. */
export function findSpans(
  text: string,
  policy: PiiPolicy,
  options: { tool?: boolean } = {},
): FoundSpan[] {
  const collector = createCollector();
  collector.text(text, () => {}, { locate: true, tool: options.tool });
  const detections = detectWithRules(collector.segments, policy);
  const found: FoundSpan[] = [];
  detections.forEach((detection, i) => {
    if (!Array.isArray(detection)) throw (detection as { error: unknown }).error;
    const origin = collector.segments[i].origin ?? ((offset: number) => offset);
    for (const finding of mergeFindings(detection, collector.segments[i].text)) {
      found.push({
        type: finding.type,
        start: origin(finding.start),
        end: origin(finding.end),
        rule: finding.rule ?? finding.source,
      });
    }
  });
  return found.sort((a, b) => a.start - b.start);
}

export interface Score {
  /** Values of the type in the corpus. */
  expected: number;
  /** Of those, found as the type. */
  hit: number;
  /** Of those, found with the same start and end. */
  exact: number;
  /** Of those, covered by a finding of any type. */
  masked: number;
  /** Ranges found as the type. */
  found: number;
  /** Of those, on a value of the type. */
  correct: number;
  /** Of those, on a value of another type: masked, with another label. */
  confused: number;
  /** Of those, on text that is no personal value. */
  spurious: number;
  precision: number;
  recall: number;
  f1: number;
}

export interface Miss {
  sample: string;
  type: PiiType;
  text: string;
  rule?: string;
}

export interface EvaluationReport {
  samples: number;
  characters: number;
  /** Any type: was a personal value masked, and was a masked range personal. */
  overall: Score;
  types: Partial<Record<PiiType, Score>>;
  byLang: Record<string, Score>;
  byShape: Record<string, Score>;
  /** Values that rules cannot find (`~`), and how many were masked all the same. */
  beyond: Partial<Record<PiiType, { expected: number; masked: number }>>;
  /** Share of the characters of the values that no finding covers. */
  leakRate: number;
  json: { checked: number; broken: string[] };
  /** Values not found, and findings on text that is not personal. For tuning. */
  missed: Miss[];
  spurious: Miss[];
  /** Values masked under another type's label: `IMEI as CREDIT_CARD` and how often. */
  confusions: Record<string, number>;
}

function emptyScore(): Score {
  return {
    expected: 0,
    hit: 0,
    exact: 0,
    masked: 0,
    found: 0,
    correct: 0,
    confused: 0,
    spurious: 0,
    precision: 1,
    recall: 1,
    f1: 1,
  };
}

/** The score under `key`, made when it is not there yet. */
function scoreIn<Key extends string>(scores: Partial<Record<Key, Score>>, key: Key): Score {
  const kept = scores[key];
  if (kept) return kept;
  const made = emptyScore();
  scores[key] = made;
  return made;
}

function close(score: Score, anyType: boolean): Score {
  const right = anyType ? score.correct + score.confused : score.correct;
  const got = anyType ? score.masked : score.hit;
  score.precision = score.found === 0 ? 1 : right / score.found;
  score.recall = score.expected === 0 ? 1 : got / score.expected;
  const sum = score.precision + score.recall;
  score.f1 = sum === 0 ? 0 : (2 * score.precision * score.recall) / sum;
  return score;
}

const overlaps = (a: { start: number; end: number }, b: { start: number; end: number }) =>
  a.start < b.end && b.start < a.end;

export function evaluate(samples: readonly LabeledSample[], policy: PiiPolicy): EvaluationReport {
  const overall = emptyScore();
  const types: Partial<Record<PiiType, Score>> = {};
  const byLang: Record<string, Score> = {};
  const byShape: Record<string, Score> = {};
  const beyond: EvaluationReport["beyond"] = {};
  const missed: Miss[] = [];
  const spurious: Miss[] = [];
  const confusions: Record<string, number> = {};
  const json = { checked: 0, broken: [] as string[] };
  let characters = 0;
  let valueChars = 0;
  let leakedChars = 0;

  const typeOf = (type: PiiType) => scoreIn(types, type);

  for (const sample of samples) {
    characters += sample.text.length;
    // A `tool_…` shape is what a span holds under its tool arguments or tool result attribute.
    const found = findSpans(sample.text, policy, { tool: sample.shape.startsWith("tool_") });
    const groups = [overall, scoreIn(byLang, sample.lang), scoreIn(byShape, sample.shape)];

    for (const span of sample.spans) {
      const covering = found.filter((other) => overlaps(span, other));
      if (span.beyond) {
        const line = beyond[span.type] ?? { expected: 0, masked: 0 };
        beyond[span.type] = line;
        line.expected++;
        if (covering.length > 0) line.masked++;
        continue;
      }
      const same = covering.filter((other) => other.type === span.type);
      const score = typeOf(span.type);
      for (const each of [score, ...groups]) {
        each.expected++;
        if (covering.length > 0) each.masked++;
      }
      if (same.length > 0) score.hit++;
      if (same.some((other) => other.start === span.start && other.end === span.end)) score.exact++;
      if (covering.some((other) => other.start === span.start && other.end === span.end)) {
        for (const each of groups) each.exact++;
      }
      if (same.length === 0 && covering.length > 0) {
        const pair = `${span.type} as ${covering[0].type}`;
        confusions[pair] = (confusions[pair] ?? 0) + 1;
      }
      if (same.length === 0 && covering.length === 0) {
        missed.push({
          sample: sample.id,
          type: span.type,
          text: sample.text.slice(span.start, span.end),
        });
      }
      valueChars += span.end - span.start;
      for (let at = span.start; at < span.end; at++) {
        if (!found.some((other) => other.start <= at && at < other.end)) leakedChars++;
      }
    }

    for (const span of found) {
      const on = sample.spans.filter((other) => overlaps(span, other));
      const score = typeOf(span.type);
      const kind = on.some((other) => other.type === span.type)
        ? "correct"
        : on.length > 0
          ? "confused"
          : "spurious";
      for (const each of [score, ...groups]) {
        each.found++;
        each[kind]++;
      }
      if (kind === "spurious") {
        spurious.push({
          sample: sample.id,
          type: span.type,
          text: sample.text.slice(span.start, span.end),
          rule: span.rule,
        });
      }
    }

    if (isJson(sample.text)) {
      json.checked++;
      if (!isJson(redactText(sample.text, policy))) json.broken.push(sample.id);
    }
  }

  for (const score of Object.values(types)) if (score) close(score, false);
  for (const score of [overall, ...Object.values(byLang), ...Object.values(byShape)]) {
    close(score, true);
  }
  return {
    samples: samples.length,
    characters,
    overall,
    types,
    byLang,
    byShape,
    beyond,
    leakRate: valueChars === 0 ? 0 : leakedChars / valueChars,
    json,
    missed,
    spurious,
    confusions,
  };
}

function isJson(text: string): boolean {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed !== null && typeof parsed === "object";
  } catch {
    return false;
  }
}

/** The lowest precision and recall a type may have: what a change must not go below. */
export interface Baseline {
  overall: { precision: number; recall: number };
  types: Partial<Record<PiiType, { precision: number; recall: number }>>;
}

const floor2 = (value: number) => Math.floor(value * 100) / 100;

/** A baseline from a report: its numbers, rounded down to two decimals. */
export function baselineOf(report: EvaluationReport): Baseline {
  const types: Baseline["types"] = {};
  for (const type of PII_TYPE_IDS) {
    const score = report.types[type];
    if (score) types[type] = { precision: floor2(score.precision), recall: floor2(score.recall) };
  }
  return {
    overall: { precision: floor2(report.overall.precision), recall: floor2(report.overall.recall) },
    types,
  };
}

/** One line per number that is below the baseline. Empty: the rules did not get worse. */
export function belowBaseline(report: EvaluationReport, baseline: Baseline): string[] {
  const out: string[] = [];
  const check = (
    name: string,
    score: Score | undefined,
    floor: { precision: number; recall: number },
  ) => {
    if (!score) {
      out.push(`${name}: not in the report`);
      return;
    }
    for (const key of ["precision", "recall"] as const) {
      if (score[key] + 1e-9 < floor[key]) {
        out.push(`${name}: ${key} ${score[key].toFixed(3)} is below ${floor[key].toFixed(2)}`);
      }
    }
  };
  check("overall", report.overall, baseline.overall);
  for (const [type, floor] of Object.entries(baseline.types)) {
    if (floor) check(type, report.types[type as PiiType], floor);
  }
  return out;
}

const pct = (value: number) => `${(value * 100).toFixed(1)}%`.padStart(7);

function row(name: string, score: Score): string {
  return [
    name.padEnd(22),
    String(score.expected).padStart(6),
    String(score.found).padStart(6),
    pct(score.precision),
    pct(score.recall),
    pct(score.f1),
    pct(score.expected === 0 ? 1 : score.masked / score.expected),
    String(score.spurious).padStart(6),
  ].join(" ");
}

/** The report as text, for the terminal. No value of a sample is in it. */
export function formatReport(report: EvaluationReport): string {
  const head = `${"".padEnd(22)} ${"values".padStart(6)} ${"found".padStart(6)} ${"prec".padStart(7)} ${"recall".padStart(7)} ${"F1".padStart(7)} ${"masked".padStart(7)} ${"false".padStart(6)}`;
  const lines = [
    `${report.samples} samples, ${report.characters} characters`,
    "",
    head,
    row("ALL (any type)", report.overall),
    "",
  ];
  for (const type of PII_TYPE_IDS) {
    const score = report.types[type];
    if (score) lines.push(row(type, score));
  }
  lines.push("", "by language");
  for (const [lang, score] of Object.entries(report.byLang).sort()) lines.push(row(lang, score));
  lines.push("", "by shape");
  for (const [shape, score] of Object.entries(report.byShape).sort()) lines.push(row(shape, score));
  lines.push("", "beyond rules (names and addresses in free text): masked of expected");
  for (const [type, line] of Object.entries(report.beyond)) {
    if (line) lines.push(`${type.padEnd(22)} ${line.masked} of ${line.expected}`);
  }
  lines.push(
    "",
    `leak rate (characters of values left readable): ${pct(report.leakRate).trim()}`,
    `JSON documents still valid after redaction: ${report.json.checked - report.json.broken.length} of ${report.json.checked}`,
  );
  return lines.join("\n");
}
