import assert from "node:assert/strict";
import { test } from "node:test";
import { analyzeProblems } from "../analyze";
import { resolveProblemThresholds } from "../thresholds";
import { type ProblemKind, WINDOW_PROBLEM_KINDS } from "../types";
import { BENCH_ANCHOR, type BenchWindow, buildBench } from "./cases";
import { BENCH_DOMAINS } from "./domains";
import {
  benchOptions,
  causeOf,
  type KindScore,
  nearOf,
  precisionOf,
  recallOf,
  rootOf,
  scoreBench,
  scoreTable,
  stepOf,
} from "./score";

/**
 * The rules scored on the bench: planted faults, clean sessions and
 * look-alikes in three domains, one held out. Each score is pinned: a change
 * that lowers one fails here, and the table it prints says which.
 */

const DAY = 86_400_000;
const T = resolveProblemThresholds({});
const windows = buildBench();
const score = scoreBench(windows, T);

/** Today's scores. Raise a pin when a rule gets better; never lower one to let a change through. */
const PINS: Readonly<
  Record<ProblemKind, { precision: number; recall: number; step: number; cause: number | null }>
> = {
  error_group: { precision: 1, recall: 1, step: 1, cause: 1 },
  error_burst: { precision: 1, recall: 1, step: 1, cause: 1 },
  retry_while_failing: { precision: 1, recall: 1, step: 1, cause: 1 },
  repeated_call: { precision: 1, recall: 1, step: 1, cause: 1 },
  call_circle: { precision: 1, recall: 1, step: 1, cause: 1 },
  slow_call: { precision: 1, recall: 1, step: 1, cause: 1 },
  large_arguments: { precision: 1, recall: 1, step: 1, cause: 1 },
  search_run: { precision: 1, recall: 1, step: 1, cause: null },
  guessed_tool: { precision: 1, recall: 1, step: 1, cause: 1 },
  ended_on_failure: { precision: 1, recall: 1, step: 1, cause: 1 },
  recovery_path: { precision: 1, recall: 1, step: 1, cause: 1 },
  segment_outlier: { precision: 1, recall: 1, step: 1, cause: 1 },
  change_point: { precision: 1, recall: 1, step: 1, cause: 1 },
  run_no_answer: { precision: 1, recall: 1, step: 1, cause: 1 },
  answer_truncated: { precision: 1, recall: 1, step: 1, cause: 1 },
  context_growth: { precision: 1, recall: 1, step: 1, cause: 1 },
  hidden_error: { precision: 1, recall: 1, step: 1, cause: 1 },
  fixed_call: { precision: 1, recall: 1, step: 1, cause: 1 },
  chained_calls: { precision: 1, recall: 1, step: 1, cause: 1 },
  costlier_model: { precision: 1, recall: 1, step: 1, cause: 1 },
  never_works: { precision: 1, recall: 1, step: 1, cause: 1 },
  time_limit_cut: { precision: 1, recall: 1, step: 1, cause: 1 },
  tool_pending: { precision: 1, recall: 1, step: 1, cause: 1 },
  empty_answer: { precision: 1, recall: 1, step: 1, cause: 1 },
};

/** The root cause the contrast search names, on the kinds it is searched for: planted ones named, random ones not. */
const ROOT_PINS: Readonly<Partial<Record<ProblemKind, number>>> = {
  error_group: 1,
  ended_on_failure: 1,
  change_point: 1,
  answer_truncated: 1,
  context_growth: 1,
  // A run cut because one tool takes the time: time is named, and not where runs are cut at random.
  run_no_answer: 1,
};

test("the bench is the same on every build, and moving the anchor moves every event with it", () => {
  assert.deepEqual(buildBench(), windows);
  const later = buildBench(BENCH_ANCHOR + 3 * DAY);
  assert.deepEqual(
    later.map((window) => window.rows.map((row) => row.at - 3 * DAY)),
    windows.map((window) => window.rows.map((row) => row.at)),
  );
  assert.equal(
    new Set(windows.flatMap((w) => w.rows.map((row) => row.id))).size,
    windows.flatMap((w) => w.rows).length,
  );
});

test("three domains, one held out, with their own tool names", () => {
  assert.equal(BENCH_DOMAINS.length, 3);
  assert.deepEqual(
    BENCH_DOMAINS.filter((domain) => domain.heldOut).map((domain) => domain.id),
    ["logs"],
  );
  const names = BENCH_DOMAINS.map((domain) => new Set(Object.values(domain.tools)));
  for (const [i, a] of names.entries())
    for (const b of names.slice(i + 1))
      assert.deepEqual(
        [...a].filter((name) => b.has(name)),
        [],
      );
  // Every tool a row names is one of the domains' own.
  const known = new Set(BENCH_DOMAINS.flatMap((domain) => Object.values(domain.tools)));
  const used = new Set(
    windows.flatMap((w) => w.rows.flatMap((row) => (row.toolId ? [row.toolId] : []))),
  );
  assert.deepEqual(
    [...used].filter((name) => !known.has(name)),
    [],
  );
});

test("every session window has faults of each kind, look-alikes, and three clean sessions for each other one", () => {
  for (const window of windows.filter((w) => w.role === "sessions")) {
    const clean = window.sessions.filter((s) => s.kind === null && s.lookAlikeOf === null);
    assert.ok(clean.length >= 3 * (window.sessions.length - clean.length), window.id);
    const planted = new Set(window.sessions.flatMap((s) => (s.kind ? [s.kind] : [])));
    const resembled = new Set(
      window.sessions.flatMap((s) => (s.lookAlikeOf ? [s.lookAlikeOf] : [])),
    );
    for (const kind of score.all.map((row) => row.kind)) {
      if (WINDOW_PROBLEM_KINDS.includes(kind)) continue;
      assert.ok(planted.has(kind), `${window.id} plants ${kind}`);
      if (kind !== "error_group") assert.ok(resembled.has(kind), `${window.id} resembles ${kind}`);
    }
    // Every planted fault knows its step.
    assert.deepEqual(
      window.sessions.filter((s) => s.kind !== null && s.step === null).map((s) => s.sessionId),
      [],
    );
  }
  // Every window kind has a scenario in every domain, and a window that resembles it.
  for (const domain of BENCH_DOMAINS) {
    const own = windows.filter((w) => w.domain === domain.id);
    for (const kind of WINDOW_PROBLEM_KINDS) {
      assert.ok(
        own.some((w) => w.planted?.kind === kind),
        `${domain.id} plants ${kind}`,
      );
      assert.ok(
        own.some((w) => w.resembles === kind),
        `${domain.id} resembles ${kind}`,
      );
    }
  }
});

const at = (value: number | null) => value ?? 1;

function check(rows: readonly KindScore[], label: string) {
  for (const row of rows) {
    const pin = PINS[row.kind];
    assert.ok(at(precisionOf(row)) >= pin.precision, `${label} ${row.kind} precision`);
    assert.ok(at(recallOf(row)) >= pin.recall, `${label} ${row.kind} recall`);
    assert.ok(at(stepOf(row)) >= pin.step, `${label} ${row.kind} step`);
    if (pin.cause !== null) assert.ok(at(causeOf(row)) >= pin.cause, `${label} ${row.kind} cause`);
    const root = ROOT_PINS[row.kind];
    if (root !== undefined) {
      assert.ok(row.rootScored > 0, `${label} ${row.kind} root cause scored`);
      assert.ok(at(rootOf(row)) >= root, `${label} ${row.kind} root cause`);
    }
  }
}

test("each rule scores at least its pin, on every domain and on the held-out one", (t) => {
  t.diagnostic(`\n${scoreTable(score)}`);
  if (score.misses.length > 0) t.diagnostic(score.misses.join("\n"));
  check(score.all, "all");
  check(score.heldOut, "held-out");
  // Every kind was planted, so a score of no faults cannot pass for a perfect one.
  assert.deepEqual(
    score.all.filter((row) => row.faults === 0).map((row) => row.kind),
    [],
  );
  for (const row of score.all)
    assert.ok(nearOf(row) === null || at(nearOf(row)) >= at(stepOf(row)));
});

test("the score can fail: loose thresholds report look-alikes, strict ones miss faults", () => {
  const loose = scoreBench(windows, {
    ...T,
    repeatMinCalls: 3,
    searchRunMinSearches: 2,
    largeArgsBytes: 50_000,
    slowMedianMultiple: 5,
  });
  const fell = (rows: readonly KindScore[], measure: (row: KindScore) => number | null) =>
    rows
      .filter((row) => at(measure(row)) < 1)
      .map((row) => row.kind)
      .sort();
  assert.deepEqual(fell(loose.all, precisionOf), [
    "large_arguments",
    "repeated_call",
    "search_run",
    "slow_call",
  ]);
  const strict = scoreBench(windows, { ...T, retryMinFailures: 4, largeArgsBytes: 1_000_000 });
  assert.deepEqual(fell(strict.all, recallOf), ["large_arguments", "retry_while_failing"]);
});

test("runs that end without an answer at random name no cause; a clean window lists no issue", () => {
  const random = windows.filter((w) => w.id.endsWith("/no-answer-random"));
  assert.equal(random.length, 3);
  assert.ok(random.every((w) => w.planted?.cause === null));
  // Scored as a cause that is right only when none is named.
  const row = score.all.find((one) => one.kind === "run_no_answer")!;
  assert.equal(row.causeScored, 6);
  assert.equal(row.causeRight, 6);
});

test("a sub-agent's work that got longer, and a person who answers later, read as a slower tool only when waits are not left out", () => {
  const slowerIds = (window: BenchWindow, waits: boolean) =>
    analyzeProblems(window.rows, benchOptions({ ...window, waits }, T))
      .problems.filter((problem) => problem.kind === "change_point")
      .map((problem) => problem.subjectKey);
  for (const domain of BENCH_DOMAINS) {
    const own = (id: string) => windows.find((w) => w.id === `${domain.id}/${id}`)!;
    const { read, delegate, wait } = domain.tools;
    // Every tool judged, as before: both look-alikes are listed as a tool that got slower.
    assert.deepEqual(slowerIds(own("slower-delegate"), false), [`${delegate}|latency`]);
    assert.deepEqual(slowerIds(own("slower-wait"), false), [`${wait}|latency`]);
    // Left out: neither is listed, and the ordinary tool that got slower still is.
    assert.deepEqual(slowerIds(own("slower-delegate"), true), []);
    assert.deepEqual(slowerIds(own("slower-wait"), true), []);
    assert.deepEqual(slowerIds(own("slower"), true), [`${read}|latency`]);
    // Why each was left out: one read from the runs, one by the caller's rule.
    const untimed = (id: string) =>
      Object.fromEntries(
        (analyzeProblems(own(id).rows, benchOptions(own(id), T)).untimedTools ?? []).map((tool) => [
          tool.toolId,
          tool.reason,
        ]),
      );
    assert.deepEqual(untimed("slower-wait"), { [delegate]: "delegates", [wait]: "waits" });
    assert.deepEqual(untimed("slower"), { [delegate]: "delegates" });
  }
});

test("a run cut because one tool takes the time names time as its cause, with the tool the time goes to", () => {
  for (const domain of BENCH_DOMAINS) {
    const own = (id: string) => windows.find((w) => w.id === `${domain.id}/${id}`)!;
    const issue = (id: string) =>
      analyzeProblems(own(id).rows, benchOptions(own(id), T)).problems.find(
        (problem) => problem.kind === "run_no_answer",
      )!;
    const timed = issue("no-answer-timed");
    assert.equal(timed.cause?.cause?.kind, "tool_time");
    // The slow runs take 30 s or more of tool time; the others, under 3 s.
    const ms = timed.cause!.cause!.calls!;
    assert.ok(ms >= 30_000 && ms <= 39_000, `${domain.id}: ${ms}`);
    assert.equal(timed.cause!.facts?.causeTimeTool, domain.tools.slow);
    assert.ok(Number(timed.cause!.facts?.causeTimeToolShare) > 0.9);
    // Every run makes the same calls: no driver is found, and the issue's own facts are as before.
    assert.equal(timed.metrics.driverKind, undefined);
    assert.equal(typeof timed.metrics.limitMs, "number");
    // Cut at random: no cause of time, and no facts about where the time goes.
    const random = issue("no-answer-timed-random");
    assert.equal(random.cause?.cause ?? null, null);
    assert.equal(random.cause?.facts, undefined);
    // Where many calls of one tool drive the cut, the driver stays the cause shown.
    assert.notEqual(issue("no-answer-driven").cause?.cause?.kind, "tool_time");
  }
});
