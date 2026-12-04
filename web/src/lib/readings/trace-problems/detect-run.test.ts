import assert from "node:assert/strict";
import { test } from "node:test";
import { analyzeProblems } from "./analyze";
import { problemAdvice, problemLabel, problemSummary } from "./copy";
import { detectNoAnswerRuns } from "./detect-run";
import { problemGroup } from "./groups";
import { buildTimelines, MODEL_CALL_TYPE } from "./timeline";
import type { ProblemEventRow, RunCompletion, RunSummary } from "./types";

/**
 * Runs that ended without an answer: the last model call was cut off, as
 * Agent health reads "Aborted". A run whose task was completed anyway is left
 * out. What the runs have in common (a time limit, the number of tool calls,
 * one tool) is said when the window shows it, and the issue stands without it.
 */

const T0 = Date.UTC(2026, 10, 1);
const MIN = 60_000;
const LIMIT = 45_000;
const KEY = "run_no_answer:runs";

interface Spec {
  calls: number;
  /** The run ended without an answer. */
  cut: boolean;
  durationMs?: number;
  /** What task completion says of the run's task; null when it did not read it. */
  completion?: RunCompletion | null;
  /** The tools the run calls, in turn; two general ones when left out. */
  tools?: readonly string[];
  /** How the cut-off call says it ended; left out, it reports nothing (no finish reason, no tokens). */
  cutReason?: string;
}

const row = (fields: Partial<ProblemEventRow> & Pick<ProblemEventRow, "id" | "type" | "at">) =>
  ({
    sessionId: "s",
    invocationId: null,
    toolId: null,
    tookMs: null,
    error: null,
    argsBytes: null,
    argHash: null,
    requestedToolId: null,
    model: null,
    inputTokens: null,
    outputTokens: null,
    costUsd: null,
    ...fields,
  }) as ProblemEventRow;

/**
 * Runs spread over a week, each with its tool calls and two model calls. The
 * first model call asks for the tools and reports how it ended. The last one
 * answers, or is cut off: no finish reason and no tokens.
 */
function project(specs: readonly Spec[]): { runs: RunSummary[]; rows: ProblemEventRow[] } {
  const runs: RunSummary[] = [];
  const rows: ProblemEventRow[] = [];
  specs.forEach((spec, i) => {
    const at = T0 + i * 7 * MIN;
    const traceId = `t${i}`;
    const sessionId = `s${i % 43}`;
    const durationMs =
      spec.durationMs ?? (spec.cut ? LIMIT + (i % 5) * 50 : 8_000 + (i % 9) * 1_000);
    runs.push({ traceId, at, durationMs, completion: spec.completion ?? null });
    const model = (id: string, offset: number, fields: Partial<ProblemEventRow>) =>
      rows.push(
        row({
          id: `${traceId}-${id}`,
          type: MODEL_CALL_TYPE,
          sessionId,
          at: at + offset,
          traceId,
          model: "m",
          ...fields,
        }),
      );
    model("m0", 0, { finishReason: "tool-calls", inputTokens: 900, outputTokens: 40 });
    const tools = spec.tools ?? ["read-file", "list-files"];
    for (let k = 0; k < spec.calls; k += 1) {
      rows.push(
        row({
          id: `${traceId}-${k}`,
          type: "invoke_end",
          sessionId,
          at: at + 100 + k * 1_000,
          toolId: tools[k % tools.length]!,
          tookMs: 500,
          traceId,
        }),
      );
    }
    model(
      "m1",
      durationMs - 100,
      spec.cut
        ? { finishReason: spec.cutReason ?? null, inputTokens: null, outputTokens: null }
        : { finishReason: "stop", inputTokens: 1_200, outputTokens: 80 },
    );
  });
  return { runs, rows };
}

/** 600 runs: few calls rarely end without an answer, many calls often do, in both halves of the week. */
function withDriver(over: (spec: Spec, i: number) => Spec = (spec) => spec): Spec[] {
  return Array.from({ length: 600 }, (_, i) => {
    const many = i % 5 === 0;
    return over({ calls: many ? 6 : 2, cut: many ? i % 4 === 0 : i % 97 === 1 }, i);
  });
}

const find = (specs: readonly Spec[]) => {
  const { runs, rows } = project(specs);
  return { runs, rows, found: detectNoAnswerRuns(runs, buildTimelines(rows)) };
};

test("a run whose last model call was cut off ended without an answer; with task completion off every one is counted", () => {
  const { runs, found } = find(withDriver());
  const cut = withDriver().filter((spec) => spec.cut).length;
  assert.equal(found.instances.length, cut);
  const facts = found.facts.get(KEY)!;
  assert.equal(facts.noAnswerRuns, cut);
  assert.equal(facts.answeredRuns, runs.length - cut);
  assert.equal(facts.completionRead, false);
  assert.equal(facts.completionNotRead, cut);
});

test("a finish reason that names the abort is enough alone", () => {
  const { found } = find(withDriver((spec) => ({ ...spec, cutReason: "aborted" })));
  assert.equal(found.instances.length, withDriver().filter((spec) => spec.cut).length);
});

test("a run whose task was completed anyway is not counted, and the split is kept", () => {
  // Of the runs without an answer: every third completed anyway, every third not completed, the rest unknown.
  let n = 0;
  const specs = withDriver((spec) => {
    if (!spec.cut) return { ...spec, completion: "completed" };
    n += 1;
    return { ...spec, completion: (["completed", "not_completed", "unknown"] as const)[n % 3]! };
  });
  const { found } = find(specs);
  const cut = specs.filter((spec) => spec.cut);
  const completed = cut.filter((spec) => spec.completion === "completed").length;
  assert.equal(found.instances.length, cut.length - completed);
  const facts = found.facts.get(KEY)!;
  assert.equal(facts.completionRead, true);
  assert.equal(facts.noAnswerRuns, cut.length);
  assert.equal(facts.completedAnyway, completed);
  assert.equal(
    facts.notCompleted,
    cut.filter((spec) => spec.completion === "not_completed").length,
  );
  assert.equal(facts.completionUnknown, cut.filter((spec) => spec.completion === "unknown").length);
  assert.equal(facts.completionNotRead, 0);
});

test("no issue when every run without an answer had its task completed", () => {
  const { found } = find(withDriver((spec) => ({ ...spec, completion: "completed" })));
  assert.equal(found.instances.length, 0);
  assert.equal(found.facts.size, 0);
});

test("a run task completion did not read is counted as not read, beside the ones it did", () => {
  const specs = withDriver((spec, i) => ({
    ...spec,
    completion: i % 2 === 0 ? "not_completed" : null,
  }));
  const facts = find(specs).found.facts.get(KEY)!;
  assert.equal(facts.completionRead, true);
  assert.ok(Number(facts.completionNotRead) > 0);
  assert.equal(
    Number(facts.notCompleted) + Number(facts.completionNotRead),
    specs.filter((spec) => spec.cut).length,
  );
});

test("quiet where the export reports no endings: no finish reason and no tokens then says nothing", () => {
  const { runs, rows } = project(withDriver());
  const silent = rows.map((one) =>
    one.type === MODEL_CALL_TYPE ? { ...one, finishReason: null, outputTokens: null } : one,
  );
  assert.equal(detectNoAnswerRuns(runs, buildTimelines(silent)).instances.length, 0);
});

test("a run whose last model call failed is an error, not a run without an answer", () => {
  const { runs, rows } = project(withDriver());
  const failed = rows.map((one) =>
    one.id.endsWith("-m1") && one.finishReason === null ? { ...one, error: "timeout" } : one,
  );
  assert.equal(detectNoAnswerRuns(runs, buildTimelines(failed)).instances.length, 0);
});

test("a time limit is said when the runs stop at one time, which runs that answer never reach", () => {
  const facts = find(withDriver()).found.facts.get(KEY)!;
  assert.equal(facts.limitMs, LIMIT);
  assert.equal(facts.atLimit, facts.noAnswerRuns);
  assert.equal(facts.answeredOverLimit, 0);
});

test("no limit when the runs stop at scattered times, and the issue stands", () => {
  const specs = withDriver((spec, i) =>
    spec.cut ? { ...spec, durationMs: 6_000 + i * 997 } : spec,
  );
  const { found } = find(specs);
  assert.ok(found.instances.length > 0);
  assert.equal(found.facts.get(KEY)!.limitMs, undefined);
});

test("no limit when runs that answered take as long: slow runs are not a limit", () => {
  const specs = withDriver((spec, i) =>
    !spec.cut && i % 20 === 3 ? { ...spec, durationMs: LIMIT + 2_000 } : spec,
  );
  const { found } = find(specs);
  assert.ok(found.instances.length > 0);
  assert.equal(found.facts.get(KEY)!.limitMs, undefined);
});

test("the driver is the number of tool calls when runs with many calls end this way far more often", () => {
  const facts = find(withDriver()).found.facts.get(KEY)!;
  assert.equal(facts.driverKind, "calls");
  assert.ok(
    typeof facts.driverCalls === "number" && facts.driverCalls > 2 && facts.driverCalls <= 6,
  );
  assert.ok(Number(facts.driverRate) >= 3 * Number(facts.otherRate));
  assert.equal(facts.driverTool, undefined);
});

test("a tool is named only when it explains more than the number of calls", () => {
  // Runs with 6 calls: half of them call match_records, and only those end without an answer.
  const specs = Array.from({ length: 900 }, (_, i): Spec => {
    const many = i % 3 === 0;
    const matches = many && i % 2 === 0;
    return {
      calls: many ? 6 : 2,
      tools: matches ? ["read-file", "match_records"] : ["read-file", "list-files"],
      cut: matches && i % 4 === 0,
    };
  });
  const facts = find(specs).found.facts.get(KEY)!;
  assert.ok(
    facts.driverKind === "tool" || facts.driverKind === "tool_calls",
    String(facts.driverKind),
  );
  assert.equal(facts.driverTool, "match_records");
  // Every run calls read-file: it is in all of these runs, and explains none.
  assert.notEqual(facts.driverTool, "read-file");
});

test("no driver when nothing sets the runs apart", () => {
  const specs = Array.from({ length: 600 }, (_, i) => ({
    calls: i % 5 === 0 ? 6 : 2,
    cut: i % 30 === 7,
  }));
  const { found } = find(specs);
  assert.ok(found.instances.length > 0);
  assert.equal(found.facts.get(KEY)!.driverKind, undefined);
});

test("the issue is shown as Ended without an answer, under Errors, with its split, its limit and its driver", () => {
  let n = 0;
  const specs = withDriver((spec) => {
    if (!spec.cut) return { ...spec, completion: "completed" };
    n += 1;
    return { ...spec, completion: n % 4 === 0 ? "completed" : "not_completed" };
  });
  const { runs, rows } = project(specs);
  const analysis = analyzeProblems(rows, { requireEvidence: true, runs });
  const issue = analysis.problems.find((problem) => problem.kind === "run_no_answer");
  assert.ok(issue, "shown");
  assert.equal(problemLabel(issue), "Ended without an answer");
  assert.equal(problemGroup(issue), "errors");
  assert.equal(issue.severity, "high");
  assert.match(
    problemSummary(issue),
    /^\d+ runs of \d+ ended without an answer, \d+ at 45 seconds; of runs with \d+ or more tool calls, .+ end this way, against .+ of the others\. Of \d+ runs that ended without an answer, the task was completed anyway in \d+ \(not counted here\), not completed in \d+ and not read in 0\.$/,
  );
  assert.match(
    issue.evidence!.cause,
    /^Of \d+ runs with \d+ or more tool calls, .+ ended without an answer/,
  );
  assert.match(
    issue.evidence!.control,
    /the task was completed anyway in \d+ .* 0 took 45 s or longer\.$/,
  );
  assert.equal(issue.evidence!.target.unit, "share");
  assert.match(
    problemAdvice(issue),
    /^Find what stops these runs before the model answers at 45 seconds/,
  );
  // The calls of such a run are wasted: the run gave the user nothing.
  const cause = analysis.waste.causes.find((one) => one.problemId === issue.id);
  assert.ok(cause && cause.wastedCalls > 0);
  assert.deepEqual([cause.tokens.input, cause.tokens.output], [0, 0], "no tokens are charged");
});

test("with task completion off the issue says so and is never more than medium", () => {
  const { runs, rows } = project(withDriver());
  const analysis = analyzeProblems(rows, { requireEvidence: true, runs });
  const issue = analysis.problems.find((problem) => problem.kind === "run_no_answer")!;
  assert.equal(issue.severity, "medium");
  assert.match(
    problemSummary(issue),
    /Task completion is off, so these runs are not checked against it\.$/,
  );
  assert.match(issue.evidence!.control, /^Task completion is off/);
});

test("not read without the evidence check, or without runs", () => {
  const { runs, rows } = project(withDriver());
  const has = (options: Parameters<typeof analyzeProblems>[1]) =>
    analyzeProblems(rows, options).problems.some((problem) => problem.kind === "run_no_answer");
  assert.equal(has({ runs }), false);
  assert.equal(has({ requireEvidence: true }), false);
});
