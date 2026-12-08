import assert from "node:assert/strict";
import { test } from "node:test";
import { analyzeProblems } from "./analyze";
import { benchSession, runSummary, seeded } from "./bench/builder";
import {
  candidateWords,
  causeSentence,
  ruledOutSentence,
  TIER_LABELS,
  tierMeaning,
} from "./cause-copy";
import { issueTier } from "./evidence";
import type { ProblemEventRow, RunSummary } from "./types";

/**
 * Each issue's cause, beside it: what its runs have in common against the
 * others, the tier that says how sure it is, and the words the Panel shows.
 */

const T0 = Date.UTC(2026, 10, 1);
const HOUR = 3_600_000;

function releaseWindow(atRandom: boolean) {
  const random = seeded(atRandom ? 7 : 3);
  const rows: ProblemEventRow[] = [];
  const runs: RunSummary[] = [];
  for (let k = 0; k < 160; k += 1) {
    const traceId = `run-${k}`;
    const s = benchSession(`s${k}`, T0 + k * HOUR).run(traceId);
    const release = random() < 0.4 ? "v2" : "v1";
    const fails = atRandom ? random() < 0.15 : random() < (release === "v2" ? 0.4 : 0.01);
    s.call("list_items")
      .call("save_item", fails ? { error: "Error: name must be 64 characters or less" } : {})
      .call("read_item");
    rows.push(...s.rows);
    runs.push(runSummary(traceId, s.rows, false, release));
  }
  return { rows, runs };
}

test("an error carried by one release names it, with what was ruled out; at random, none is named", () => {
  const planted = releaseWindow(false);
  const issue = analyzeProblems(planted.rows, {
    requireEvidence: true,
    runs: planted.runs,
  }).problems.find((problem) => problem.kind === "error_group");
  assert.ok(issue?.cause, "a cause was searched for");
  assert.equal(issue.cause.cause?.kind, "release");
  assert.equal(issue.cause.cause?.value, "v2");
  assert.ok(issue.cause.ruledOut.length <= 5);
  assert.equal(issue.tier, "supported");
  assert.match(
    causeSentence(issue, issue.cause.cause!),
    /^Release v2: \d+% of \d+ calls of save_item fail with this error, against \d+(\.\d)?% of the other \d+\.$/,
  );

  const random = releaseWindow(true);
  const spread = analyzeProblems(random.rows, {
    requireEvidence: true,
    runs: random.runs,
  }).problems.find((problem) => problem.kind === "error_group");
  assert.ok(spread?.cause);
  assert.equal(spread.cause.cause, null);
  // An existing kind shown on its evidence stays supported without a cause.
  assert.equal(spread.tier, "supported");
});

test("without evidence required, no cause and no tier are read: the issues are as before", () => {
  const { rows, runs } = releaseWindow(false);
  for (const problem of analyzeProblems(rows, { runs }).problems) {
    assert.equal(problem.cause, undefined);
    assert.equal(problem.tier, undefined);
  }
});

test("the cause and the tier are added beside an issue: its metrics are as without them", () => {
  const { rows, runs } = releaseWindow(false);
  const withRuns = analyzeProblems(rows, { requireEvidence: true, runs });
  const without = analyzeProblems(rows, { requireEvidence: true });
  const strip = (problems: typeof withRuns.problems) =>
    problems.map(({ cause: _cause, tier: _tier, ...rest }) => rest);
  assert.deepEqual(strip(withRuns.problems), strip(without.problems));
});

test("a cut answer or a growing run without a cause is a hypothesis; every other listed issue is supported", () => {
  assert.equal(issueTier({ kind: "answer_truncated" }), "hypothesis");
  assert.equal(
    issueTier({ kind: "answer_truncated", cause: { cause: null, ruledOut: [] } }),
    "hypothesis",
  );
  const cause = {
    kind: "model" as const,
    toolId: null,
    calls: null,
    value: "small",
    with: { hit: 20, runs: 40 },
    without: { hit: 0, runs: 200 },
  };
  assert.equal(issueTier({ kind: "context_growth", cause: { cause, ruledOut: [] } }), "supported");
  assert.equal(issueTier({ kind: "error_group" }), "supported");
  assert.equal(issueTier({ kind: "hidden_error" }), "supported");
});

test("the words: each candidate in plain words, each tier with its meaning", () => {
  const issue = { kind: "answer_truncated" as const, toolIds: [], metrics: {} };
  const of = (kind: Parameters<typeof candidateWords>[1]["kind"], fields = {}) =>
    candidateWords(issue, { kind, toolId: "fetch", calls: 4, value: "v2", ...fields });
  assert.equal(of("calls"), "4 tool calls or more before it");
  assert.equal(of("tool"), "a call of fetch before it");
  assert.equal(of("model"), "the model v2");
  assert.equal(of("release"), "release v2");
  assert.equal(of("before"), "right after a call of fetch");
  assert.equal(of("input", { calls: 12_000 }), "an input of 12,000 tokens or more");
  assert.equal(
    ruledOutSentence(issue, {
      kind: "segment",
      toolId: null,
      calls: null,
      value: "codex",
      with: { hit: 5, runs: 50 },
      without: { hit: 5, runs: 50 },
      lift: 1,
      coverage: 0.5,
      dropped: "one_half",
    }),
    "Running on codex: seen in one half of the window only.",
  );
  assert.deepEqual(Object.values(TIER_LABELS), ["Verified", "Supported", "Hypothesis"]);
  assert.match(tierMeaning("hypothesis", false), /no fix is given/);
  for (const text of [tierMeaning("verified", true), tierMeaning("supported", true)])
    assert.match(text, /^[A-Z].*\.$/);
});
