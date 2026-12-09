import assert from "node:assert/strict";
import { test } from "node:test";
import { causeFix } from "@/lib/views/fixes/cause-fixes";
import { analyzeProblems, LOOK_AT_CAUSE } from "./analyze";
import { storedCause } from "./causes";
import { causeProof } from "./proof";
import { TEST_T0, testSession } from "./testing";
import type { ProblemEventRow } from "./types";

/**
 * Showing more (`sessionIssueCoverage`): a tool that never works, failures
 * whose reason no rule can read listed to look at, and no tool that waits
 * counted as repeated. Off, the reading is as before.
 */

const HOUR = 3_600_000;

/** Twelve sessions over two days: each lists and reads; `fail` decides what the step tool does. */
function sessions(fail: (k: number) => string | null, steps = 2): ProblemEventRow[] {
  return Array.from({ length: 12 }, (_, k) => {
    const s = testSession(`s${k}`, TEST_T0 + k * 4 * HOUR)
      .call("list_items")
      .call("read_item");
    for (let n = 0; n < steps; n += 1) {
      const error = fail(k * steps + n);
      s.call("prepare_item", error === null ? {} : { error });
    }
    return s.call("read_item").rows;
  }).flat();
}

const read = (rows: ProblemEventRow[], coverage: boolean) =>
  analyzeProblems(rows, { requireEvidence: true, ...(coverage ? { coverage } : {}) });

test("a tool that never works is one issue, with its error told with it", () => {
  const rows = sessions(() => "invalid argument: id is required");
  const before = read(rows, false);
  assert.ok(before.problems.some((problem) => problem.kind === "error_group"));
  assert.ok(!before.problems.some((problem) => problem.kind === "never_works"));

  const after = read(rows, true);
  const never = after.problems.find((problem) => problem.kind === "never_works");
  assert.ok(never, "listed");
  assert.deepEqual(never.toolIds, ["prepare_item"]);
  assert.equal(never.metrics.failures, 24);
  assert.equal(never.tier, "supported");
  assert.equal(
    never.evidence?.cause,
    "No call of prepare_item worked in the window; 100% failed with one message, of 1 message in all.",
  );
  // Its error is not listed beside it.
  assert.ok(
    !after.problems.some(
      (problem) => problem.toolIds[0] === "prepare_item" && problem.kind !== "never_works",
    ),
  );
  // Its failed calls are its waste.
  assert.equal(after.waste.causes.find((cause) => cause.problemId === never.id)?.failedCalls, 24);

  // Its fix: retire the tool, proven by the calls themselves.
  const stored = { ...never, metrics: { ...never.metrics, ...storedCause(never) }, windowDays: 7 };
  assert.equal(causeProof(stored)?.kind, "never_worked");
  const fix = causeFix(stored);
  assert.equal(fix?.kind, "retire");
  assert.match(fix?.suggestion.proof ?? "", /0 of 24 calls/);
});

test("a tool that works now and then is not one that never works", () => {
  const rows = sessions((n) => (n % 4 === 0 ? null : "invalid argument: id is required"));
  assert.ok(!read(rows, true).problems.some((problem) => problem.kind === "never_works"));
});

test("failures with only a code, in a project that sends no reasons, are listed to look at: no cause, no fix", () => {
  // One call in three of the step tool fails with a bare code; no failure of the project says why.
  const rows = sessions((n) => (n % 3 === 0 ? "500" : null), 3);
  const before = read(rows, false);
  assert.ok(!before.problems.some((problem) => problem.toolIds[0] === "prepare_item"));
  assert.ok(before.withheld?.some((count) => count.reason === "no_error_text"));

  const after = read(rows, true);
  const look = after.problems.find(
    (problem) => problem.kind === "error_group" && problem.toolIds[0] === "prepare_item",
  );
  assert.ok(look, "listed to look at");
  assert.equal(look.tier, "hypothesis");
  assert.equal(look.metrics.lookAt, true);
  assert.equal(look.cause, undefined);
  assert.equal(look.evidence?.cause, LOOK_AT_CAUSE);
  // Stored with its tier, so no fix is named for it.
  assert.deepEqual(storedCause(look), { tier: "hypothesis" });
});

test("with coverage, a tool that waits is not counted as called again and again", () => {
  // Every session asks a person five times in a row, each answer taking most of a minute, with new arguments each time.
  const rows = Array.from(
    { length: 8 },
    (_, k) =>
      testSession(`w${k}`, TEST_T0 + k * 4 * HOUR)
        .call("list_items")
        .calls(5, "ask_person", { ms: 40_000 })
        .call("read_item").rows,
  ).flat();
  const waits = { check: (toolId: string) => toolId === "ask_person" };
  const plain = analyzeProblems(rows, { waits });
  assert.ok(plain.problems.some((problem) => problem.kind === "repeated_call"));
  const covered = analyzeProblems(rows, { waits, requireEvidence: true, coverage: true });
  assert.ok(
    !covered.problems.some(
      (problem) => problem.kind === "repeated_call" || problem.kind === "slow_call",
    ),
  );
  assert.ok(
    !covered.waste.causes.some((cause) => cause.kind === "repeated_call"),
    "no waste claimed for it",
  );
});

test("with coverage, a costly call sent again with the same arguments after it returned is a repeated call, with its fix and proof", () => {
  // Eight sessions each map a repository twice in a row, a minute and a half each, with the same arguments.
  const rows = Array.from(
    { length: 8 },
    (_, k) =>
      testSession(`r${k}`, TEST_T0 + k * 4 * HOUR)
        .call("list_items")
        .call("map_repository", { hash: `repo-${k}`, ms: 87_000 })
        .call("map_repository", { hash: `repo-${k}`, ms: 87_000, gapMs: 3_000 })
        .call("read_item").rows,
  ).flat();
  assert.ok(!read(rows, false).problems.some((problem) => problem.kind === "repeated_call"));
  const found = read(rows, true).problems.find((problem) => problem.kind === "repeated_call");
  assert.ok(found, "listed");
  assert.equal(found.metrics.sameArgsAfterAnswer, 8);
  assert.equal(found.metrics.laterRunRepeats, 0);
  assert.equal(found.metrics.repeatedMs, 8 * 87_000);
  const stored = { ...found, metrics: { ...found.metrics, ...storedCause(found) }, windowDays: 7 };
  assert.equal(stored.metrics.tier, "supported");
  assert.equal(
    causeProof(stored)?.text,
    "8 calls were sent with the same arguments after the first call had returned, in the same run.",
  );
  assert.equal(causeFix(stored)?.kind, "enrich");
});

test("with coverage, a tool that became slower is read on its medians, without a floor of calls a day", () => {
  // Three calls a day: about 7 s for four days, then about 40 s for four.
  const rows = Array.from(
    { length: 24 },
    (_, k) =>
      testSession(`d${k}`, TEST_T0 + Math.floor(k / 3) * 24 * HOUR + (k % 3) * HOUR)
        .call("list_items")
        .call("run_check", { ms: (k < 12 ? 7_000 : 40_000) + (k % 3) * 300 }).rows,
  ).flat();
  const slower = (coverage: boolean) =>
    read(rows, coverage).problems.find(
      (problem) => problem.kind === "change_point" && problem.subjectKey === "run_check|latency",
    );
  assert.equal(slower(false), undefined);
  const found = slower(true);
  assert.ok(found, "listed");
  assert.equal(found.metrics.readBy, "medians");
  assert.equal(found.metrics.since, TEST_T0 + 4 * 24 * HOUR);
});

test("with coverage, one day before a change is no level to compare with", () => {
  // Twelve calls on one day at about 1 s, then twelve a day at about 3 s for two days.
  const rows = Array.from({ length: 36 }, (_, k) => {
    const day = k < 12 ? 0 : k < 24 ? 1 : 2;
    return testSession(`o${k}`, TEST_T0 + day * 24 * HOUR + (k % 12) * HOUR)
      .call("list_items")
      .call("search_web", { ms: (day === 0 ? 800 : 2_200) + (k % 5) * 50 }).rows;
  }).flat();
  assert.ok(
    !read(rows, true).problems.some(
      (problem) => problem.kind === "change_point" && problem.subjectKey === "search_web|latency",
    ),
  );
});

/** Sessions that call a tool `times` times in a row, each with new arguments; `n` sessions of 12 do it. */
function newWorkRuns(n: number, times = 5): ProblemEventRow[] {
  return Array.from({ length: 12 }, (_, k) => {
    const s = testSession(`a${k}`, TEST_T0 + k * 4 * HOUR).call("list_items");
    if (k < n)
      for (let c = 0; c < times; c += 1) s.call("fetch_page", { hash: `page-${k}-${c}`, ms: 900 });
    return s.call("read_item").rows;
  }).flat();
}

test("with coverage, a call sent again with different arguments is listed to look at when big enough: no cause, no fix, no waste", () => {
  const rows = newWorkRuns(12);
  const before = read(rows, false);
  assert.ok(!before.problems.some((problem) => problem.kind === "repeated_call"));
  assert.ok(before.withheld?.some((count) => count.reason === "different_arguments"));

  const after = read(rows, true);
  const look = after.problems.find((problem) => problem.kind === "repeated_call");
  assert.ok(look, "listed to look at");
  assert.equal(look.tier, "hypothesis");
  assert.equal(look.metrics.lookAt, true);
  assert.equal(look.metrics.lookAtReason, "different_arguments");
  assert.equal(look.cause, undefined);
  assert.match(look.evidence?.cause ?? "", /^Not known: each call sent different arguments/);
  assert.equal(look.evidence?.effect, "48 calls after the first of each run, 54 s in the tool.");
  assert.ok(
    !after.waste.causes.some((cause) => cause.problemId === look.id),
    "no waste claimed for it",
  );
  assert.ok(!after.withheld?.some((count) => count.reason === "different_arguments"));
  const stored = { ...look, metrics: { ...look.metrics, ...storedCause(look) }, windowDays: 7 };
  assert.deepEqual(storedCause(look), { tier: "hypothesis" });
  assert.equal(causeFix(stored), null);
});

test("with coverage, a pattern with no cause seen fewer than ten times stays held back", () => {
  const after = read(newWorkRuns(8), true);
  assert.ok(!after.problems.some((problem) => problem.kind === "repeated_call"));
  assert.ok(after.withheld?.some((count) => count.reason === "different_arguments"));
});

test("with coverage, calls slow over the whole window are listed to look at, with no cause", () => {
  // Every session waits over the limit on one tool, on every day alike.
  const rows = Array.from(
    { length: 12 },
    (_, k) =>
      testSession(`l${k}`, TEST_T0 + k * 4 * HOUR)
        .call("list_items")
        .call("build_report", { ms: 45_000 })
        .call("read_item").rows,
  ).flat();
  assert.ok(!read(rows, false).problems.some((problem) => problem.kind === "slow_call"));
  const look = read(rows, true).problems.find((problem) => problem.kind === "slow_call");
  assert.ok(look, "listed to look at");
  assert.equal(look.tier, "hypothesis");
  assert.equal(look.metrics.lookAtReason, "no_baseline_change");
  assert.equal(look.evidence?.scope, "build_report, in 12 sessions.");
});
