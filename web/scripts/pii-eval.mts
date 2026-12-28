/**
 * Measures the PII Redaction rules.
 *
 *   pnpm --filter @ratel/platform pii:eval [--misses] [--strict] [--write-baseline]
 *   pnpm --filter @ratel/platform pii:eval --data <folder> --out <folder> [--limit 20000]
 *
 * Without `--data`: the labelled corpus in `src/lib/ingest/pii/__fixtures__/corpus/`. Prints
 * precision, recall and F1 per PII type, by language and by shape, the leak rate, and whether
 * every JSON document is still valid after redaction. `--misses` lists what was not found and
 * what was found by mistake (the corpus is made up, so its values can be printed).
 * `--write-baseline` stores the numbers as the floor that `evaluate.test.ts` holds.
 *
 * With `--data`: a private run over real telemetry (`*.jsonl`, one JSON record per line, in any
 * folder depth). There are no labels, so it reports what the rules found (per type, per field
 * name) and what they may have left: after redaction it looks again with loose probes and counts
 * what still looks personal. It writes `report.json` and `report.txt` into `--out`. The report
 * holds counts, field names and the SHAPE of what is left (`aaaa.aaa@aaaa.aa`: letters as `a`,
 * digits as `9`), never a value. It refuses an `--out` inside this repository or inside `--data`,
 * and it never writes into `--data`.
 */
import { createReadStream, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { PII_TYPE_IDS, type PiiType } from "@/lib/ingest/pii/catalogue";
import { createCollector } from "@/lib/ingest/pii/collect";
import { detectWithRules } from "@/lib/ingest/pii/detect-rules";
import {
  baselineOf,
  type EvaluationReport,
  evaluate,
  formatReport,
  findSpans,
  parseCorpus,
} from "@/lib/ingest/pii/evaluate";
import { mergeFindings } from "@/lib/ingest/pii/merge";
import { redactCollectedSync } from "@/lib/ingest/pii/redact";
import { fieldName, fieldNameType, fitsField } from "@/lib/ingest/pii/rules/field-names";
import type { PiiPolicy } from "@/lib/ingest/pii/types";

const { values: args } = parseArgs({
  options: {
    misses: { type: "boolean", default: false },
    strict: { type: "boolean", default: false },
    "write-baseline": { type: "boolean", default: false },
    data: { type: "string" },
    out: { type: "string" },
    limit: { type: "string", default: "0" },
  },
});

const FIXTURES = join(import.meta.dirname, "../src/lib/ingest/pii/__fixtures__");
const REPO = resolve(import.meta.dirname, "../..");
const print = (text: string) => process.stdout.write(`${text}\n`);

/** Every type on: a type that is off cannot be measured. */
const policy = (strict: boolean): PiiPolicy => ({
  types: new Set(PII_TYPE_IDS),
  strict,
  style: "label",
  salt: "evaluation",
});

function corpus() {
  const folder = join(FIXTURES, "corpus");
  return readdirSync(folder)
    .filter((name) => name.endsWith(".jsonl"))
    .sort()
    .flatMap((name) => parseCorpus(readFileSync(join(folder, name), "utf8")));
}

function synthetic() {
  const samples = corpus();
  const started = performance.now();
  const report = evaluate(samples, policy(args.strict));
  const seconds = (performance.now() - started) / 1000;
  print(args.strict ? "Strict: no context word needed for a digit-only ID\n" : "Every type on, context words needed\n");
  print(formatReport(report));
  print(`speed: ${(report.characters / 1_000_000 / seconds).toFixed(1)} MB of text per second (with scoring)`);
  if (args.misses) printMisses(report);
  if (args["write-baseline"]) {
    if (args.strict) throw new Error("the baseline is for the run without --strict");
    writeFileSync(join(FIXTURES, "baseline.json"), `${JSON.stringify(baselineOf(report), null, 2)}\n`);
    print("\nbaseline.json written");
  }
}

function printMisses(report: EvaluationReport) {
  const tally = (items: EvaluationReport["missed"], key: (item: EvaluationReport["missed"][number]) => string) => {
    const counts = new Map<string, { count: number; examples: string[] }>();
    for (const item of items) {
      const entry = counts.get(key(item)) ?? { count: 0, examples: [] };
      entry.count++;
      if (entry.examples.length < 4) entry.examples.push(`${item.sample}: ${JSON.stringify(item.text)}`);
      counts.set(key(item), entry);
    }
    return [...counts].sort((a, b) => b[1].count - a[1].count);
  };
  print("\nnot found");
  for (const [type, { count, examples }] of tally(report.missed, (item) => item.type)) {
    print(`  ${type} ${count}\n    ${examples.join("\n    ")}`);
  }
  print("\nmasked under another label");
  for (const [pair, count] of Object.entries(report.confusions).sort((a, b) => b[1] - a[1])) {
    print(`  ${pair} ${count}`);
  }
  print("\nfound on text that is not personal");
  for (const [rule, { count, examples }] of tally(report.spurious, (item) => `${item.type} by ${item.rule}`)) {
    print(`  ${rule} ${count}\n    ${examples.join("\n    ")}`);
  }
}

// ---------- the private run ----------

/** Letters as `a`, digits as `9`: what a value looks like, without the value. */
const shapeOf = (text: string) =>
  text.replace(/\p{Lu}/gu, "A").replace(/\p{L}/gu, "a").replace(/\d/g, "9").slice(0, 60);

/** What may still be personal after redaction. Loose on purpose: a hit is a question, not a leak. */
const PROBES: readonly (readonly [name: string, re: RegExp])[] = [
  ["email-like (@ and a domain)", /[^\s"'<>(),;:@]+@[^\s"'<>(),;:@]+\.[A-Za-z]{2,}/g],
  ["phone-like (+ and 8 or more digits)", /\+\d[\d ().-]{7,}\d/g],
  ["token-like (eyJ…)", /eyJ[\w-]{10,}(?:\.[\w-]+)*/g],
  ["card-like (13 to 19 digits in groups)", /(?<![\w.-])\d{4}[ -]\d{4}[ -]\d{4}[ -]\d{1,7}(?![\w-])/g],
];

function files(folder: string): string[] {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    if (statSync(path).isDirectory()) return files(path);
    return name.endsWith(".jsonl") ? [path] : [];
  });
}

const bump = (map: Map<string, number>, key: string, by = 1) => map.set(key, (map.get(key) ?? 0) + by);
const top = (map: Map<string, number>, n = 40) =>
  Object.fromEntries([...map].sort((a, b) => b[1] - a[1]).slice(0, n));

/**
 * Every text of a record after redaction, with the name of the field that holds it: the loose
 * probes run on each, and a personal field name with a value that is still readable is counted.
 */
function lookAgain(
  value: unknown,
  key: string | null,
  seen: { probe: (name: string, key: string | null, match: string) => void; field: (name: string) => void },
): void {
  if (Array.isArray(value)) {
    for (const item of value) lookAgain(item, key, seen);
  } else if (value && typeof value === "object") {
    for (const [name, inner] of Object.entries(value)) lookAgain(inner, name, seen);
  } else if (typeof value === "string") {
    if (value.startsWith("{") || value.startsWith("[")) {
      try {
        lookAgain(JSON.parse(value), key, seen);
        return;
      } catch {
        // Not JSON: read as text.
      }
    }
    for (const [name, re] of PROBES) {
      for (const match of value.matchAll(re)) seen.probe(name, key, match[0]);
    }
    if (key === null) return;
    const type = fieldNameType(key);
    if (type && fitsField(type, value, key)) {
      seen.field(`${fieldName(key)} (${type})`);
    }
  }
}

async function privateRun(data: string, out: string) {
  const dataPath = resolve(data);
  const outPath = resolve(out);
  const inside = (parent: string, child: string) => !relative(parent, child).startsWith("..");
  if (inside(REPO, outPath)) throw new Error("--out must be outside this repository");
  if (inside(dataPath, outPath)) throw new Error("--out must be outside --data");
  const limit = Number(args.limit);
  const rules = policy(false);

  const found = new Map<string, number>();
  const foundByRule = new Map<string, number>();
  const foundShapes = new Map<string, number>();
  const foundUnder = new Map<string, number>();
  const foundUnderField = new Map<string, number>();
  const strictRules = policy(true);
  const left = new Map<string, number>();
  const leftShapes = new Map<string, number>();
  const leftUnder = new Map<string, number>();
  const leftFields = new Map<string, number>();
  let records = 0;
  let unreadable = 0;
  let characters = 0;
  let failed = 0;
  const started = performance.now();

  for (const file of files(dataPath)) {
    let lines = 0;
    for await (const line of createInterface({ input: createReadStream(file), crlfDelay: Infinity })) {
      if (limit > 0 && lines >= limit) break;
      if (line.trim() === "") continue;
      lines++;
      let record: unknown;
      try {
        record = JSON.parse(line);
      } catch {
        unreadable++;
        continue;
      }
      records++;
      characters += line.length;
      const collector = createCollector();
      collector.value(record, (next) => {
        record = next;
      });
      // What was found, by which rule, under which field, and what it looks like: the way to see
      // a rule that is wrong on real data without reading the data.
      detectWithRules(collector.segments, rules).forEach((detection, i) => {
        if (!Array.isArray(detection)) return;
        const segment = collector.segments[i];
        for (const finding of mergeFindings(detection, segment.text)) {
          const by = finding.rule ?? `field ${segment.key === null ? "?" : fieldName(segment.key)}`;
          bump(foundByRule, `${finding.type} by ${by}`);
          bump(foundUnder, `${finding.type} under ${segment.key === null ? "(no field)" : fieldName(segment.key)}`);
          bump(foundShapes, `${finding.type}: ${shapeOf(segment.text.slice(finding.start, finding.end))}`);
        }
      });
      const outcome = redactCollectedSync(collector, rules);
      failed += outcome.failed;
      for (const [type, count] of outcome.counts) bump(found, type, count);
      collector.finish();
      // What each field name gave, by the name alone: which names carry personal data here.
      for (const segment of collector.segments) {
        if (segment.key === null) continue;
        const type = fieldNameType(segment.key);
        if (type) bump(foundUnderField, `${fieldName(segment.key)} (${type})`);
      }
      lookAgain(record, null, {
        probe: (name, key, match) => {
          // Strict finds it: the other mode left it on purpose (a team mailbox, a number with no word).
          const why = findSpans(match, strictRules).length > 0 ? "found in Strict" : "no rule finds it";
          bump(left, `${name}, ${why}`);
          bump(leftShapes, `${name}: ${shapeOf(match)} (${Math.floor(match.length / 10) * 10}+ characters)`);
          bump(leftUnder, `${name}: under ${key === null ? "(no field)" : fieldName(key)}`);
        },
        field: (name) => bump(leftFields, name),
      });
    }
  }

  const seconds = (performance.now() - started) / 1000;
  const report = {
    note: "Counts, field names and shapes only. No value of the data is in this file.",
    records,
    unreadableLines: unreadable,
    megabytes: Number((characters / 1_000_000).toFixed(1)),
    megabytesPerSecond: Number((characters / 1_000_000 / seconds).toFixed(1)),
    valuesThatCouldNotBeChecked: failed,
    found: Object.fromEntries(PII_TYPE_IDS.flatMap((type: PiiType) => (found.has(type) ? [[type, found.get(type)]] : []))),
    foundByRule: top(foundByRule, 80),
    foundShapes: top(foundShapes, 120),
    foundUnder: top(foundUnder, 120),
    fieldNamesSeen: top(foundUnderField),
    stillLooksPersonal: Object.fromEntries(left),
    stillLooksPersonalShapes: top(leftShapes, 60),
    stillLooksPersonalUnder: top(leftUnder, 60),
    personalFieldsStillReadable: top(leftFields),
  };
  mkdirSync(outPath, { recursive: true });
  writeFileSync(join(outPath, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  const text = [
    `${records} records, ${report.megabytes} MB, ${report.megabytesPerSecond} MB per second`,
    "",
    "found, per type",
    ...Object.entries(report.found).map(([type, count]) => `  ${type.padEnd(22)} ${count}`),
    "",
    "still looks personal after redaction (loose probes: each hit is a question)",
    ...Object.entries(report.stillLooksPersonal).map(([name, count]) => `  ${name.padEnd(40)} ${count}`),
    "",
    "personal field names whose value is still readable",
    ...Object.entries(report.personalFieldsStillReadable).map(([name, count]) => `  ${name.padEnd(40)} ${count}`),
  ].join("\n");
  writeFileSync(join(outPath, "report.txt"), `${text}\n`);
  print(text);
  print(`\nwritten: ${join(outPath, "report.json")}`);
}

if (args.data) {
  if (!args.out) throw new Error("--data needs --out, a folder outside this repository");
  await privateRun(args.data, args.out);
} else {
  synthetic();
}
