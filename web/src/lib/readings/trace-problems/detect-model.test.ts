import assert from "node:assert/strict";
import { test } from "node:test";
import { analyzeProblems } from "./analyze";
import { benchSession } from "./bench/builder";
import {
  detectContextGrowth,
  detectTruncatedAnswers,
  GROWTH_SUBJECT,
  keepsGrowing,
  stoppedAtLimit,
  TRUNCATED_SUBJECT,
} from "./detect-model";
import { buildTimelines } from "./timeline";
import type { ProblemEventRow } from "./types";

/**
 * Issues read from model calls alone: answers cut at the output limit, and
 * runs whose input keeps growing step after step.
 */

const T0 = Date.UTC(2026, 10, 1);
const HOUR = 3_600_000;
const TRUNCATED = `answer_truncated:${TRUNCATED_SUBJECT}`;
const GROWTH = `context_growth:${GROWTH_SUBJECT}`;

test("a finish reason of the output limit reads as cut, in each provider's words", () => {
  for (const reason of ["length", "max_tokens", "MAX_TOKENS", " max_output_tokens "])
    assert.equal(stoppedAtLimit({ finishReason: reason }), true, reason);
  for (const reason of ["stop", "end_turn", "tool_calls", "pause_turn", "aborted", "", null])
    assert.equal(stoppedAtLimit({ finishReason: reason }), false, String(reason));
});

test("cut answers: one occurrence a session, the step is the cut call, the limit is named", () => {
  const rows: ProblemEventRow[] = [];
  const steps: string[] = [];
  for (let k = 0; k < 20; k += 1) {
    const s = benchSession(`s${k}`, T0 + k * HOUR)
      .model({ finishReason: "tool_calls" })
      .call("read");
    if (k < 5) {
      s.model({ output: 4_096, finishReason: "length" });
      steps.push(s.lastId);
      s.model({ output: 200, finishReason: "stop" });
    } else s.model({ output: 500, finishReason: "stop" });
    rows.push(...s.rows);
  }
  const found = detectTruncatedAnswers(buildTimelines(rows));
  assert.equal(found.instances.length, 5);
  assert.deepEqual(
    found.instances.map((instance) => instance.eventId),
    steps,
  );
  const facts = found.facts.get(TRUNCATED)!;
  assert.equal(facts.truncatedCalls, 5);
  assert.equal(facts.modelCalls, 45);
  assert.equal(facts.continuedAfter, 5);
  assert.equal(facts.outputLimit, 4_096);
  assert.equal(facts.scopeSessions, 20);
});

test("cut answers: nothing is read where model calls report no finish reason", () => {
  const rows = Array.from(
    { length: 10 },
    (_, k) => benchSession(`s${k}`, T0 + k * HOUR).model({ output: 4_096 }).rows,
  ).flat();
  assert.equal(detectTruncatedAnswers(buildTimelines(rows)).instances.length, 0);
});

test("cut answers: no limit is named when the cut answers end at many sizes", () => {
  const rows = Array.from(
    { length: 6 },
    (_, k) =>
      benchSession(`s${k}`, T0 + k * HOUR).model({
        output: 1_000 + k * 500,
        finishReason: "max_tokens",
      }).rows,
  ).flat();
  const found = detectTruncatedAnswers(buildTimelines(rows));
  assert.equal(found.instances.length, 6);
  assert.equal(found.facts.get(TRUNCATED)!.outputLimit, undefined);
});

test("growth: the rule needs enough steps, a multiple, a slope and steps that rise", () => {
  assert.equal(keepsGrowing([3_000, 6_000, 9_000, 12_000, 15_000]), false, "too few steps");
  assert.equal(keepsGrowing([3_000, 6_000, 9_000, 12_000, 15_000, 18_000]), true);
  assert.equal(keepsGrowing([30_000, 33_000, 36_000, 39_000, 42_000, 45_000]), false, "under 3×");
  assert.equal(keepsGrowing([100, 300, 500, 700, 900, 1_100]), false, "slope too small");
  assert.equal(
    keepsGrowing([3_000, 20_000, 4_000, 22_000, 5_000, 24_000]),
    false,
    "falls every other step",
  );
});

function growingRun(id: string, at: number, growing: boolean, tool = "fetch_page") {
  const s = benchSession(id, at).run(`${id}-run`);
  s.model({ input: 3_000 }).call("list");
  s.model({ input: 3_100 }).call("read");
  s.model({ input: 2_900 });
  const start = s.lastId;
  for (let step = 1; step <= 5; step += 1) {
    s.call(growing ? tool : "read");
    s.model({ input: growing ? 2_900 + 3_000 * step : 3_000 });
  }
  return { rows: s.rows, start };
}

test("growth: one occurrence a run, from the step where it starts, with the tool called while it grew", () => {
  const rows: ProblemEventRow[] = [];
  const starts: string[] = [];
  for (let k = 0; k < 12; k += 1) {
    const run = growingRun(`s${k}`, T0 + k * HOUR, k < 4);
    rows.push(...run.rows);
    if (k < 4) starts.push(run.start);
  }
  const found = detectContextGrowth(buildTimelines(rows));
  assert.equal(found.instances.length, 4);
  assert.deepEqual(
    found.instances.map((instance) => instance.eventId),
    starts,
  );
  for (const instance of found.instances) {
    assert.equal(instance.metrics.growthTool, "fetch_page");
    assert.equal(instance.metrics.firstInput, 3_000);
    assert.equal(instance.metrics.lastInput, 17_900);
  }
  const facts = found.facts.get(GROWTH)!;
  assert.equal(facts.runs, 12);
  assert.equal(facts.growingRuns, 4);
  assert.equal(facts.growthTool, "fetch_page");
  assert.equal(facts.growthToolShare, 1);
});

test("growth: nothing is read where one model call covers many tool calls", () => {
  const rows: ProblemEventRow[] = [];
  for (let k = 0; k < 5; k += 1) {
    const s = benchSession(`s${k}`, T0 + k * HOUR).run(`r${k}`);
    s.model({ input: 3_000 });
    for (let c = 0; c < 8; c += 1) s.call("read");
    s.model({ input: 30_000 });
    rows.push(...s.rows);
  }
  assert.equal(detectContextGrowth(buildTimelines(rows)).instances.length, 0);
});

test("the new kinds are read only where evidence is required", () => {
  const rows: ProblemEventRow[] = [];
  for (let k = 0; k < 14; k += 1) rows.push(...growingRun(`g${k}`, T0 + k * HOUR, k < 6).rows);
  for (let k = 0; k < 20; k += 1) {
    const s = benchSession(`t${k}`, T0 + k * HOUR)
      .model({ finishReason: "tool_calls" })
      .call("read");
    s.model({ output: 4_096, finishReason: k < 5 ? "length" : "stop" });
    rows.push(...s.rows);
  }
  const kinds = (result: ReturnType<typeof analyzeProblems>) => [
    ...result.problems.map((problem) => problem.kind),
    ...(result.minor ?? []).map((minor) => minor.kind),
  ];
  const plain = kinds(analyzeProblems(rows));
  assert.ok(!plain.includes("answer_truncated"));
  assert.ok(!plain.includes("context_growth"));
  const read = kinds(analyzeProblems(rows, { requireEvidence: true }));
  assert.ok(read.includes("answer_truncated"));
  assert.ok(read.includes("context_growth"));
});
