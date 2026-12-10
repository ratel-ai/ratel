import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { PII_TYPE_IDS } from "@/lib/ingest/pii/catalogue";
import {
  type Baseline,
  baselineOf,
  belowBaseline,
  evaluate,
  findSpans,
  formatReport,
  markSample,
  parseCorpus,
  parseSample,
} from "@/lib/ingest/pii/evaluate";
import type { PiiPolicy } from "@/lib/ingest/pii/types";

const FIXTURES = join(import.meta.dirname, "__fixtures__");

/** The policy of `pnpm pii:eval`: every type on, context words needed. */
const policy: PiiPolicy = {
  types: new Set(PII_TYPE_IDS),
  strict: false,
  style: "label",
  salt: "evaluation",
};

const raw = (text: string, shape = "user_message") => ({ id: "t", shape, lang: "en", text });

test("a marked sample gives its text and where each value stands, and back", () => {
  const sample = parseSample(
    raw("Write to {{EMAIL|ana@example.com}}, {{PERSON_NAME~|Ana Rios}} said. Key sk-¦abc"),
  );
  assert.equal(sample.text, "Write to ana@example.com, Ana Rios said. Key sk-abc");
  assert.deepEqual(
    sample.spans.map((span) => [span.type, sample.text.slice(span.start, span.end), span.beyond]),
    [
      ["EMAIL", "ana@example.com", false],
      ["PERSON_NAME", "Ana Rios", true],
    ],
  );
  assert.equal(
    markSample(sample).text,
    "Write to {{EMAIL|ana@example.com}}, {{PERSON_NAME~|Ana Rios}} said. Key sk-abc",
  );
  assert.throws(() => parseSample(raw("{{NOT_A_TYPE|x}}")), /unknown type/);
});

test("a value inside JSON in JSON is found at its place in the outer text", () => {
  const inner = JSON.stringify({ email: "josé@example.com", note: 'said "hi"\n' });
  const text = JSON.stringify({ content: [{ type: "text", text: inner }] });
  const [span, ...rest] = findSpans(text, policy);
  assert.deepEqual(rest, []);
  assert.equal(span.type, "EMAIL");
  assert.equal(text.slice(span.start, span.end), "josé@example.com");

  // Written with an escape, the value is longer in the outer text than it is when read.
  const escaped = '{"first_name":"Jos\\u00e9","email":"jose@example.es"}';
  assert.deepEqual(
    findSpans(escaped, policy).map((found) => escaped.slice(found.start, found.end)),
    ["Jos\\u00e9", "jose@example.es"],
  );
});

test("scores: found, missed, found under another label, found by mistake", () => {
  const samples = parseCorpus(
    [
      raw("mail {{EMAIL|ana@example.com}} and {{EMAIL|not-an-email}}"),
      raw("the key is {{API_KEY|4111 1111 1111 1111}}"),
      raw("server at 203.0.113.9 answered"),
      raw("{{PERSON_NAME~|Ana Rios}} called from {{CITY~|Madrid}}"),
    ]
      .map((sample, i) => JSON.stringify({ ...sample, id: `s${i}` }))
      .join("\n"),
  );
  const report = evaluate(samples, policy);
  assert.equal(report.samples, 4);
  assert.deepEqual(
    // Masked: the made-up card under the key's label is not readable any more, so it counts.
    [report.overall.expected, report.overall.masked, report.overall.found, report.overall.spurious],
    [3, 2, 3, 1],
  );
  assert.equal(report.types.EMAIL?.recall, 0.5);
  assert.equal(report.types.EMAIL?.precision, 1);
  assert.deepEqual(report.confusions, { "API_KEY as CREDIT_CARD": 1 });
  assert.deepEqual(
    report.missed.map((miss) => [miss.sample, miss.text]),
    [["s0", "not-an-email"]],
  );
  assert.deepEqual(
    report.spurious.map((miss) => [miss.sample, miss.type, miss.text]),
    [["s2", "IP_ADDRESS", "203.0.113.9"]],
  );
  // Names in free text are counted apart: no rule can find them, and they are not misses.
  assert.deepEqual(report.beyond, {
    PERSON_NAME: { expected: 1, masked: 0 },
    CITY: { expected: 1, masked: 0 },
  });
  assert.ok(report.leakRate > 0 && report.leakRate < 1);
  assert.match(formatReport(report), /ALL \(any type\)/);
});

test("a baseline holds the numbers of a report, and names what fell below it", () => {
  const good = evaluate(parseCorpus(JSON.stringify(raw("mail {{EMAIL|ana@example.com}}"))), policy);
  const baseline = baselineOf(good);
  assert.deepEqual(baseline, {
    overall: { precision: 1, recall: 1 },
    types: { EMAIL: { precision: 1, recall: 1 } },
  });
  assert.deepEqual(belowBaseline(good, baseline), []);
  const worse = evaluate(
    parseCorpus(JSON.stringify(raw("mail {{EMAIL|ana@example.com}} and {{EMAIL|ana at example}}"))),
    policy,
  );
  assert.deepEqual(belowBaseline(worse, baseline), [
    "overall: recall 0.500 is below 1.00",
    "EMAIL: recall 0.500 is below 1.00",
  ]);
});

// ---- the gate: the rules on the committed corpus

const corpus = readdirSync(join(FIXTURES, "corpus"))
  .filter((name) => name.endsWith(".jsonl"))
  .sort()
  .flatMap((name) => parseCorpus(readFileSync(join(FIXTURES, "corpus", name), "utf8")));
const report = evaluate(corpus, policy);

test("the corpus has every PII type, six languages and text with nothing personal", () => {
  assert.ok(corpus.length >= 2500, `${corpus.length} samples`);
  // A score about a handful of values says little: every type has enough of them.
  for (const type of PII_TYPE_IDS) {
    const expected = report.types[type]?.expected ?? 0;
    assert.ok(expected >= 10, `${type} has ${expected} values`);
  }
  for (const lang of ["en", "es", "it", "pt", "de", "fr"]) {
    assert.ok(report.byLang[lang], `no sample in ${lang}`);
  }
  assert.ok(corpus.some((sample) => sample.spans.length === 0));
});

test("the rules are not below the baseline on the corpus", () => {
  const baseline = JSON.parse(readFileSync(join(FIXTURES, "baseline.json"), "utf8")) as Baseline;
  assert.deepEqual(belowBaseline(report, baseline), []);
  // The first targets of the plan, whatever the baseline file says.
  assert.ok(report.overall.precision >= 0.98, `precision ${report.overall.precision}`);
  assert.ok(report.overall.recall >= 0.95, `recall ${report.overall.recall}`);
});

test("redaction leaves every JSON document of the corpus valid", () => {
  assert.ok(report.json.checked > 500, `${report.json.checked} documents`);
  assert.deepEqual(report.json.broken, []);
});
