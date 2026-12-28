import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { costFor } from "@/lib/ingest/pricing";
import { aggregateInstances, analyzeProblems, compareProblems, severityOf } from "./analyze";
import {
  ERROR_CLASS_LABELS,
  errorAdvice,
  PROBLEM_KIND_LABELS,
  PROBLEM_KIND_MEANING,
  problemAdvice,
  problemSummary,
  SEVERITY_LABELS,
} from "./copy";
import { fingerprintError } from "./fingerprint";
import { PRICED_MODEL, type SessionBuilder, TEST_T0, testSession } from "./testing";
import { type ProblemThresholds, resolveProblemThresholds } from "./thresholds";
import {
  type ErrorClass,
  PROBLEM_KINDS,
  type Problem,
  type ProblemEventRow,
  type ProblemInstance,
  type ProblemKind,
  WINDOW_PROBLEM_KINDS,
} from "./types";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** Every issue shown, however few its sessions: these fixtures test what is found; the threshold has its own test. */
const T: ProblemThresholds = { ...resolveProblemThresholds({}), minIssueSessions: 1 };
const rowsOf = (...builders: SessionBuilder[]): ProblemEventRow[] =>
  builders.flatMap((builder) => builder.rows);
const analyze = (rows: readonly ProblemEventRow[], windowMs?: number) =>
  analyzeProblems(rows, { thresholds: T, windowMs });
const problemOf = (problems: readonly Problem[], kind: ProblemKind) =>
  problems.find((problem) => problem.kind === kind)!;

function instance(
  sessionId: string,
  at: number,
  extra: Partial<ProblemInstance> = {},
): ProblemInstance {
  return {
    kind: "repeated_call",
    subjectKey: "list",
    toolIds: ["list"],
    sessionId,
    startAt: at,
    endAt: at + 1_000,
    calls: 4,
    toolMs: 400,
    argsBytes: 200,
    eventId: `${sessionId}-${at}`,
    costUsd: null,
    tokens: 50,
    metrics: { maxRun: 4, duplicates: 0, sameSize: 3, parallel: 0 },
    ...extra,
  };
}

test("occurrences of one kind and subject add up to one problem", () => {
  const problems = aggregateInstances([
    instance("s1", 1_000, {
      calls: 4,
      costUsd: 0.000_001,
      metrics: { maxRun: 4, duplicates: 1, sameSize: 0, parallel: 0 },
    }),
    instance("s1", 9_000, {
      calls: 6,
      toolMs: 600,
      argsBytes: 300,
      costUsd: 0.000_002,
      metrics: { maxRun: 6, duplicates: 2, sameSize: 0, parallel: 0 },
    }),
    instance("s2", 5_000, {
      calls: 5,
      toolMs: 500,
      argsBytes: 250,
      metrics: { maxRun: 5, duplicates: 0, sameSize: 0, parallel: 0 },
    }),
    instance("s3", 7_000, { subjectKey: "get", toolIds: ["get"] }),
    instance("s3", 8_000, {
      kind: "slow_call",
      toolMs: 40_000,
      metrics: { maxMs: 40_000, maxTypicalMs: null, overLimit: 1, overTypical: 0 },
    }),
  ]);
  assert.deepEqual(
    problems.map((problem) => problem.id),
    ["repeated_call:list", "repeated_call:get", "slow_call:list"],
  );
  const [list, , slow] = problems;
  assert.deepEqual(
    {
      kind: list!.kind,
      toolIds: list!.toolIds,
      occurrences: list!.occurrences,
      calls: list!.calls,
      sessions: list!.sessions,
      toolMs: list!.toolMs,
      argsBytes: list!.argsBytes,
      costUsd: list!.costUsd,
      firstSeenAt: list!.firstSeenAt,
      lastSeenAt: list!.lastSeenAt,
    },
    {
      kind: "repeated_call",
      toolIds: ["list"],
      occurrences: 3,
      calls: 15,
      sessions: 2,
      toolMs: 1_500,
      argsBytes: 750,
      costUsd: 0.000_003,
      firstSeenAt: 1_000,
      lastSeenAt: 10_000,
    },
  );
  // A number is summed, a max is kept, and what is not a number keeps its first value.
  assert.deepEqual(list!.metrics, { maxRun: 6, duplicates: 3, sameSize: 0, parallel: 0 });
  assert.deepEqual(slow!.metrics, {
    maxMs: 40_000,
    maxTypicalMs: null,
    overLimit: 1,
    overTypical: 0,
  });
  // One example per session, newest first.
  assert.deepEqual(list!.examples, [
    { sessionId: "s1", eventId: "s1-9000", at: 10_000, calls: 6 },
    { sessionId: "s2", eventId: "s2-5000", at: 6_000, calls: 5 },
  ]);
  // No priced session, no cost.
  assert.equal(problems[1]!.costUsd, null);
  const many = aggregateInstances(
    Array.from({ length: 8 }, (_, i) => instance(`s${i}`, i * 1_000)),
  );
  assert.deepEqual(
    many[0]!.examples.map((example) => example.sessionId),
    ["s7", "s6", "s5", "s4", "s3"],
  );
});

test("money sums to 6 decimals whatever the order", () => {
  const costs = [0.1, 0.2, 0.3, 0.000_000_4, 0.000_000_4, 1e-7];
  const forward = aggregateInstances(
    costs.map((costUsd, i) => instance(`s${i}`, i, { costUsd })),
  )[0]!.costUsd;
  const backward = aggregateInstances(
    [...costs].reverse().map((costUsd, i) => instance(`s${i}`, i, { costUsd })),
  )[0]!.costUsd;
  assert.equal(forward, backward);
  assert.equal(forward, 0.600_001);
});

test("a window of rows becomes problems, error groups and a line per session", () => {
  const retried = testSession("retried")
    .model(10_000, 100)
    .calls(3, "create_task", { error: "validation_failed", ms: 200 })
    .model(10_000, 100)
    .call("create_task")
    .model(10_000, 100);
  const looped = testSession("looped", TEST_T0 + HOUR)
    .search()
    .search()
    .search()
    .calls(5, "list_tasks", { hash: "same" });
  const large = testSession("large", TEST_T0 + 2 * HOUR)
    .calls(2, "update_document", { bytes: 250_000 })
    .call("render", { ms: 45_000 })
    .call("save", { unfinished: true });
  const clean = testSession("clean", TEST_T0 + 3 * HOUR)
    .call("get_task")
    .call("update_task", { requested: "update_task" });
  const outage = Array.from({ length: 3 }, (_, i) =>
    testSession(`outage-${i}`, TEST_T0 + DAY + i * 20_000)
      .call("update_task", { error: "Internal server error" })
      .call("update_task"),
  );
  const result = analyze(rowsOf(retried, looped, large, clean, ...outage), 7 * DAY);

  assert.deepEqual(
    result.problems.map((problem) => [
      problem.kind,
      problem.toolIds.join(">"),
      problem.severity,
      problem.occurrences,
      problem.calls,
      problem.sessions,
    ]),
    [
      ["error_burst", "update_task", "high", 1, 3, 3],
      ["error_group", "update_task", "high", 3, 3, 3],
      ["repeated_call", "list_tasks", "medium", 1, 5, 1],
      ["retry_while_failing", "create_task", "medium", 1, 3, 1],
      ["large_arguments", "update_document", "medium", 1, 2, 1],
      ["error_group", "create_task", "low", 3, 3, 1],
      ["search_run", "", "low", 1, 3, 1],
      ["slow_call", "render", "low", 1, 1, 1],
    ],
  );
  assert.deepEqual([...result.problems].sort(compareProblems), result.problems);

  const burst = problemOf(result.problems, "error_burst");
  assert.equal(burst.incidents!.length, 1);
  assert.deepEqual(burst.incidents![0]!.sessionIds, ["outage-0", "outage-1", "outage-2"]);
  assert.deepEqual(
    burst.examples.map((example) => example.sessionId),
    ["outage-2", "outage-1", "outage-0"],
  );
  assert.equal(burst.error!.errorClass, "server");
  assert.deepEqual(problemOf(result.problems, "repeated_call").metrics, {
    maxRun: 5,
    duplicates: 4,
    sameSize: 0,
    parallel: 0,
  });

  // The retry run and its error group cost the two round trips that read the failures.
  const roundTrip = costFor(PRICED_MODEL, { input_tokens: 10_000, output_tokens: 100 })!;
  assert.equal(problemOf(result.problems, "retry_while_failing").costUsd, roundTrip);
  const createErrors = result.errors.find((group) => group.toolId === "create_task")!;
  assert.deepEqual(
    [
      createErrors.count,
      createErrors.recovered,
      createErrors.toolMs,
      createErrors.costUsd,
      createErrors.error.noDetail,
    ],
    [3, 3, 600, roundTrip, true],
  );
  // Sessions with no priced model call have no cost at all.
  assert.equal(burst.costUsd, null);
  assert.equal(problemOf(result.problems, "slow_call").costUsd, null);

  assert.deepEqual(
    result.sessions.map((session) => [
      session.sessionId,
      session.calls,
      session.errors,
      session.problems,
      session.kinds,
    ]),
    [
      ["retried", 4, 3, 2, ["error_group", "retry_while_failing"]],
      ["looped", 5, 0, 2, ["repeated_call", "search_run"]],
      ["large", 4, 0, 2, ["slow_call", "large_arguments"]],
      ["clean", 2, 0, 0, []],
      ["outage-0", 2, 1, 2, ["error_group", "error_burst"]],
      ["outage-1", 2, 1, 2, ["error_group", "error_burst"]],
      ["outage-2", 2, 1, 2, ["error_group", "error_burst"]],
    ],
  );
  const [first, , third] = result.sessions;
  assert.deepEqual(
    {
      toolMs: first!.toolMs,
      argsBytes: first!.argsBytes,
      modelCalls: first!.modelCalls,
      tokens: first!.tokens,
      costUsd: first!.costUsd,
      unfinishedCalls: first!.unfinishedCalls,
    },
    {
      toolMs: 700,
      argsBytes: 200,
      modelCalls: 3,
      tokens: 30_300,
      costUsd: Math.round(3 * roundTrip * 1_000_000) / 1_000_000,
      unfinishedCalls: 0,
    },
  );
  assert.deepEqual(
    [third!.unfinishedCalls, third!.argsBytes, third!.toolMs, third!.costUsd, third!.modelCalls],
    [1, 500_100, 45_200, null, 0],
  );
  assert.ok(first!.startedAt < first!.endedAt);

  assert.deepEqual(result.totals, {
    sessions: 7,
    sessionsWithProblems: 6,
    calls: 21,
    errors: 6,
    noDetailErrors: 3,
    unfinishedCalls: 1,
    toolMs: 700 + 500 + 45_200 + 200 + 3 * 200,
    // One call after another in every session: waited time is the whole of it.
    waitedMs: 700 + 500 + 45_200 + 200 + 3 * 200,
    failedMs: 3 * 200 + 3 * 100,
    costUsd: first!.costUsd,
    pricedSessions: 1,
    // Measured in the one session with model calls, estimated from arguments (4 bytes a token) in the others.
    tokens: result.sessions.reduce((total, session) => total + session.tokens, 0),
    tokensMeasured: true,
    cachedTokens: 0,
  });
  assert.equal(third!.tokens, Math.round(500_100 / 4), "no model calls: the arguments' tokens");
});

test("the reading does not depend on the order of the rows, and an empty window reads as nothing", () => {
  const rows = rowsOf(
    testSession("a").calls(3, "save", { error: "x" }).calls(4, "list"),
    testSession("b", TEST_T0 + 30_000)
      .calls(2, "save", { error: "x" })
      .search()
      .search()
      .search(),
    testSession("c", TEST_T0 + 60_000)
      .model(1_000, 10)
      .call("save", { error: "x" })
      .model(1_000, 10),
  );
  const shuffled = [...rows].sort((a, b) =>
    a.id.split("").reverse().join("") < b.id.split("").reverse().join("") ? -1 : 1,
  );
  assert.notDeepEqual(
    shuffled.map((row) => row.id),
    rows.map((row) => row.id),
  );
  assert.deepEqual(analyze(shuffled, DAY), analyze(rows, DAY));
  assert.deepEqual(analyze([...rows].reverse(), DAY), analyze(rows, DAY));

  const empty = analyze([]);
  assert.deepEqual([empty.problems, empty.errors, empty.sessions], [[], [], []]);
  assert.deepEqual(empty.totals, {
    sessions: 0,
    sessionsWithProblems: 0,
    calls: 0,
    errors: 0,
    noDetailErrors: 0,
    unfinishedCalls: 0,
    toolMs: 0,
    waitedMs: 0,
    failedMs: 0,
    costUsd: null,
    pricedSessions: 0,
    tokens: 0,
    tokensMeasured: false,
    cachedTokens: 0,
  });
});

test("the window decides what a burst is measured against, and thresholds reach every detector", () => {
  // Six errors in two sessions within a minute: a burst in a week, not in the minute they fill.
  const rows = rowsOf(
    testSession("a").calls(3, "save", { error: "Internal server error" }),
    testSession("b", TEST_T0 + 5_000).calls(3, "save", { error: "Internal server error" }),
  );
  assert.equal(
    analyze(rows, 7 * DAY).problems.filter((problem) => problem.kind === "error_burst").length,
    1,
  );
  const strict = analyzeProblems(rows, {
    thresholds: { ...T, burstMinSessions: 3, retryMinFailures: 4 },
    windowMs: 7 * DAY,
  });
  assert.deepEqual(
    strict.problems.map((problem) => problem.kind),
    ["error_group"],
  );
  const loose = analyzeProblems(rows, {
    thresholds: { ...T, retryMinFailures: 2 },
    windowMs: 7 * DAY,
  });
  assert.equal(problemOf(loose.problems, "retry_while_failing").occurrences, 2);
});

test("severity follows what it cost and whether the agent got past it", () => {
  const base = { occurrences: 1, calls: 1, sessions: 1, toolMs: 0, argsBytes: 0, metrics: {} };
  const error = (errorClass: ErrorClass) => ({ ...fingerprintError("x"), errorClass });
  // An error the tool's service caused matters as soon as two sessions see it.
  assert.equal(
    severityOf({ ...base, kind: "error_group", calls: 2, sessions: 2, error: error("server") }),
    "high",
  );
  assert.equal(
    severityOf({ ...base, kind: "error_group", calls: 2, sessions: 2, error: error("validation") }),
    "low",
  );
  assert.equal(
    severityOf({
      ...base,
      kind: "error_group",
      calls: 6,
      metrics: { recovered: 6 },
      error: error("validation"),
    }),
    "medium",
  );
  assert.equal(
    severityOf({
      ...base,
      kind: "error_group",
      calls: 6,
      metrics: { recovered: 1 },
      error: error("validation"),
    }),
    "high",
  );
  assert.equal(
    severityOf({
      ...base,
      kind: "error_group",
      calls: 20,
      metrics: { recovered: 20 },
      error: error("validation"),
    }),
    "high",
  );
  assert.equal(
    severityOf({ ...base, kind: "error_burst", sessions: 2, error: error("validation") }),
    "medium",
  );
  assert.equal(
    severityOf({ ...base, kind: "error_burst", sessions: 3, error: error("validation") }),
    "high",
  );
  assert.equal(
    severityOf({ ...base, kind: "error_burst", sessions: 2, error: error("timeout") }),
    "high",
  );
  assert.equal(
    severityOf({ ...base, kind: "retry_while_failing", occurrences: 2, metrics: { recovered: 2 } }),
    "medium",
  );
  assert.equal(
    severityOf({ ...base, kind: "retry_while_failing", occurrences: 2, metrics: { recovered: 1 } }),
    "high",
  );
  assert.equal(
    severityOf({ ...base, kind: "repeated_call", metrics: { duplicates: 1 } }),
    "medium",
  );
  assert.equal(severityOf({ ...base, kind: "repeated_call", calls: 49 }), "low");
  assert.equal(severityOf({ ...base, kind: "call_circle", metrics: { errors: 1 } }), "medium");
  assert.equal(severityOf({ ...base, kind: "call_circle" }), "low");
  assert.equal(severityOf({ ...base, kind: "slow_call", toolMs: 11 * MIN }), "high");
  assert.equal(severityOf({ ...base, kind: "slow_call", toolMs: 2 * MIN }), "medium");
  assert.equal(severityOf({ ...base, kind: "slow_call", toolMs: 31_000 }), "low");
  assert.equal(severityOf({ ...base, kind: "large_arguments", argsBytes: 12_000_000 }), "high");
  assert.equal(severityOf({ ...base, kind: "large_arguments", metrics: { resent: 2 } }), "medium");
  assert.equal(severityOf({ ...base, kind: "large_arguments" }), "low");
  assert.equal(
    severityOf({ ...base, kind: "search_run", metrics: { endedWithoutCall: 1 } }),
    "medium",
  );
  assert.equal(severityOf({ ...base, kind: "search_run" }), "low");
  assert.equal(severityOf({ ...base, kind: "guessed_tool", metrics: { failed: 1 } }), "medium");
  assert.equal(severityOf({ ...base, kind: "guessed_tool" }), "low");
});

test("every kind has a label, a meaning, one sentence of numbers and one of what to change", () => {
  const oneSentence = (text: string) => text.endsWith(".") && !/[.!?]\s/.test(text.slice(0, -1));
  for (const kind of PROBLEM_KINDS) {
    assert.ok(
      PROBLEM_KIND_LABELS[kind].length > 0 && !PROBLEM_KIND_LABELS[kind].includes("_"),
      kind,
    );
    assert.ok(oneSentence(PROBLEM_KIND_MEANING[kind]), kind);
  }
  const retried = testSession("retried").calls(4, "create_task", { error: "validation_failed" });
  const named = testSession("named", TEST_T0 + HOUR)
    .calls(3, "create_task", { error: 'Field "priority" must be one of low, normal, high' })
    .call("create_task");
  const looped = testSession("looped", TEST_T0 + 2 * HOUR)
    .search()
    .search()
    .search()
    .calls(5, "list_tasks", { hash: "same" })
    .calls(4, "get_task", { bytes: 80 })
    .calls(4, "ping", { bytes: null });
  const large = testSession("large", TEST_T0 + 3 * HOUR)
    .calls(3, "update_document", { bytes: 250_000 })
    .call("attach", { bytes: 2_400_000 })
    .call("render", { ms: 45_000 })
    .call("update_task", { requested: "edit_task", error: "Task not found" });
  const circle = testSession("circle", TEST_T0 + 4 * HOUR);
  for (let i = 0; i < 3; i += 1) circle.call("edit").call("check");
  const usual = testSession("usual", TEST_T0 + 5 * HOUR)
    .calls(20, "export", { ms: 1_000, gapMs: 2 * MIN })
    .call("export", { ms: 12_000, gapMs: 2 * MIN });
  const outage = Array.from({ length: 3 }, (_, i) =>
    testSession(`outage-${i}`, TEST_T0 + DAY + i * 20_000).call("update_task", {
      error: "503 Service Unavailable",
    }),
  );
  const { problems } = analyze(
    rowsOf(retried, named, looped, large, circle, usual, ...outage),
    7 * DAY,
  );
  // The window kinds need a control over many sessions: their words are read in `detect-window.test.ts`.
  assert.deepEqual(
    [...new Set(problems.map((problem) => problem.kind))].sort(),
    PROBLEM_KINDS.filter((kind) => !WINDOW_PROBLEM_KINDS.includes(kind)).sort(),
  );
  for (const problem of problems) {
    assert.ok(oneSentence(problemSummary(problem)), `${problem.id}: ${problemSummary(problem)}`);
    assert.ok(oneSentence(problemAdvice(problem)), `${problem.id}: ${problemAdvice(problem)}`);
    assert.ok(!/undefined|NaN|null/.test(problemSummary(problem)), problemSummary(problem));
  }
  const summaryOf = (id: string) => problemSummary(problems.find((problem) => problem.id === id)!);
  const noDetail = fingerprintError("validation_failed").key;
  assert.equal(
    summaryOf(`error_group:create_task|${noDetail}`),
    "Failed 4 times in 1 session; the agent got past it 0 times.",
  );
  assert.equal(
    summaryOf(`retry_while_failing:create_task|${noDetail}`),
    "1 run of up to 4 failures in a row in 1 session; 0 ended with a call that worked.",
  );
  assert.equal(
    summaryOf(`error_burst:update_task|${fingerprintError("503 Service Unavailable").key}`),
    "1 burst of 3 errors, in up to 3 sessions within minutes of each other.",
  );
  assert.equal(
    summaryOf("repeated_call:list_tasks"),
    "1 run of up to 5 calls one after another in 1 session; 4 calls sent arguments already sent.",
  );
  assert.equal(
    summaryOf("repeated_call:get_task"),
    "1 run of up to 4 calls one after another in 1 session; 3 calls sent arguments of a size already sent.",
  );
  assert.equal(
    summaryOf("repeated_call:ping"),
    "1 run of up to 4 calls one after another in 1 session.",
  );
  assert.equal(
    summaryOf("call_circle:check>edit"),
    "Run in this order 3 times in 1 session, up to 3 times in a row.",
  );
  assert.equal(
    summaryOf("slow_call:render"),
    "1 slow call in 1 session; the longest took 45 seconds.",
  );
  assert.equal(
    summaryOf("slow_call:export"),
    "1 slow call in 1 session; the longest took 12 seconds, where the tool usually takes 1 second.",
  );
  assert.equal(
    summaryOf("large_arguments:update_document"),
    "3 calls with arguments of up to 250 KB in 1 session; 2 calls sent them again in the same session.",
  );
  assert.equal(
    summaryOf("large_arguments:attach"),
    "1 call with arguments of up to 2.4 MB in 1 session; 0 calls sent them again in the same session.",
  );
  assert.equal(
    summaryOf("search_run:search"),
    "3 searches over 1 run with no call between; 0 runs ended without a call.",
  );
  assert.equal(
    summaryOf("guessed_tool:edit_task>update_task"),
    "Asked for edit_task 1 time; update_task ran instead, and failed 1 time.",
  );

  // The advice follows the error: a bare code asks for a reason, a sentence is read for its class.
  const adviceOf = (id: string) => problemAdvice(problems.find((problem) => problem.id === id)!);
  assert.match(adviceOf(`error_group:create_task|${noDetail}`), /bare code/);
  assert.match(adviceOf(`retry_while_failing:create_task|${noDetail}`), /Return the reason/);
  assert.match(
    adviceOf(
      `retry_while_failing:create_task|${fingerprintError('Field "priority" must be one of low, normal, high').key}`,
    ),
    /Make the error say/,
  );
  assert.match(adviceOf("repeated_call:list_tasks"), /cache/);
  assert.match(adviceOf("repeated_call:ping"), /batch/);
  assert.match(adviceOf("large_arguments:update_document"), /only the change/);
  assert.match(adviceOf("large_arguments:attach"), /reference/);
  for (const errorClass of Object.keys(ERROR_CLASS_LABELS) as ErrorClass[]) {
    assert.ok(
      oneSentence(errorAdvice({ ...fingerprintError("Something went wrong here"), errorClass })),
      errorClass,
    );
    assert.ok(ERROR_CLASS_LABELS[errorClass].length > 0);
  }
  assert.deepEqual(Object.keys(SEVERITY_LABELS).sort(), ["high", "low", "medium"]);
});

test("the library is rules only: it imports nothing but itself, pricing, the error classes, the cut-off rule, the continued-run rule, the hidden-error rule and the loop rules", () => {
  const dir = dirname(fileURLToPath(import.meta.url));
  const allowed = new Set([
    "node:crypto",
    "@/lib/ingest/pricing",
    "@/lib/env-number",
    "@/lib/readings/tool-explorer/reliability",
    // The one rule for a model call that was cut off, shared with Agent health's "Aborted".
    "@/lib/readings/trace-signals/signals/cut-off",
    // The one rule for a run the session went on from at once, shared with task completion's `tool_pending`.
    "@/lib/readings/trace-signals/signals/continued",
    // The one rule for an error hidden in an OK result, shared with task completion's `hidden_error`.
    "@/lib/readings/trace-signals/signals/hidden-error",
    // The one rule for a call repeated or going in a circle, shared with task completion's `looped_out`.
    "@/lib/readings/trace-signals/signals/loops",
  ]);
  const sources = readdirSync(dir).filter(
    (name) => name.endsWith(".ts") && !name.endsWith(".test.ts"),
  );
  assert.ok(sources.length >= 8);
  for (const name of sources) {
    const text = readFileSync(join(dir, name), "utf8");
    for (const match of text.matchAll(/\bfrom\s+"([^"]+)"|\bimport\(\s*"([^"]+)"/g)) {
      const specifier = match[1] ?? match[2]!;
      assert.ok(
        specifier.startsWith("./") || allowed.has(specifier),
        `${name} imports ${specifier}`,
      );
    }
    assert.ok(!/\bfetch\(/.test(text), `${name} calls fetch`);
  }
});

test("an issue seen in fewer sessions than the threshold is not shown, anywhere the reading goes", () => {
  // A repeated call in 5 sessions and an error in 4: with the default (5 sessions), the error is too rare to show.
  const sessions = [
    ...Array.from({ length: 5 }, (_, i) =>
      testSession(`repeats-${i}`, TEST_T0 + i * HOUR).calls(5, "list_tasks"),
    ),
    ...Array.from({ length: 4 }, (_, i) =>
      testSession(`fails-${i}`, TEST_T0 + (6 + i) * HOUR)
        .call("create_task", { error: "Project 12 not found" })
        .call("list_tasks"),
    ),
  ];
  const rows = sessions.flatMap((session) => session.rows);
  const shown = analyzeProblems(rows, { thresholds: resolveProblemThresholds({}), windowMs: DAY });
  assert.equal(resolveProblemThresholds({}).minIssueSessions, 5);
  assert.deepEqual(
    shown.problems.map((problem) => problem.kind),
    ["repeated_call"],
  );
  // The error list, each session's issues and the Pareto's causes leave the one-off out too.
  assert.deepEqual(shown.errors, []);
  assert.deepEqual(
    shown.sessions
      .filter((session) => session.problems > 0)
      .map((session) => session.sessionId)
      .sort(),
    ["repeats-0", "repeats-1", "repeats-2", "repeats-3", "repeats-4"],
  );
  assert.equal(shown.totals.sessionsWithProblems, 5);
  assert.deepEqual(
    shown.waste.causes.map((cause) => cause.kind),
    ["repeated_call"],
  );
  // What the window holds is still counted whole (its failed calls, all its waste); the shares are parts of what
  // the shown issues waste, so the one shown makes all of it.
  assert.equal(shown.totals.errors, 4);
  assert.equal(shown.waste.wasted.failedCalls, 4);
  assert.equal(shown.waste.causes[0]!.share, 1);

  // A lower threshold shows the error, with its sessions.
  const all = analyzeProblems(rows, {
    thresholds: { ...resolveProblemThresholds({}), minIssueSessions: 4 },
    windowMs: DAY,
  });
  assert.deepEqual(all.problems.map((problem) => problem.kind).sort(), [
    "error_group",
    "repeated_call",
  ]);
  assert.equal(all.errors.length, 1);
  assert.equal(all.totals.sessionsWithProblems, 9);

  // Where they happened, asked for: the listed issue's occurrences, and every failed call, listed or not.
  assert.equal("whereabouts" in shown, false);
  const placed = analyzeProblems(rows, {
    thresholds: resolveProblemThresholds({}),
    windowMs: DAY,
    whereabouts: true,
  });
  const { unlisted, ...reading } = placed;
  assert.deepEqual({ ...reading, whereabouts: undefined }, { ...shown, whereabouts: undefined });
  assert.deepEqual(unlisted, [], "an error under the threshold is not offered either");
  const { occurrences = [], failedCalls = [] } = placed.whereabouts ?? {};
  assert.equal(occurrences.length, 5);
  assert.deepEqual([...new Set(occurrences.map((one) => one.problemId))], [shown.problems[0]?.id]);
  assert.equal(failedCalls.length, 4);
  assert.equal(
    `error_group:${failedCalls[0]?.errorGroup}`,
    all.problems.find((one) => one.kind === "error_group")?.id,
  );
});
