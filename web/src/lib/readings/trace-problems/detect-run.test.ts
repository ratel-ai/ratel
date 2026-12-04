import assert from "node:assert/strict";
import { test } from "node:test";
import { analyzeProblems } from "./analyze";
import { problemAdvice, problemLabel, problemSummary } from "./copy";
import { detectNoAnswerRuns } from "./detect-run";
import { problemGroup } from "./groups";
import { buildTimelines, MODEL_CALL_TYPE } from "./timeline";
import type { ProblemEventRow, RunSummary } from "./types";

/**
 * Runs that ended without an answer: the last model call was cut off, as
 * Agent health reads "Aborted", or, where the project reports no finish
 * reasons, no output tokens. Task completion is not read. What the runs have in common (a time limit, the number of tool calls,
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
  /** A span of the run ended on an error. */
  failed?: boolean;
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
    runs.push({ traceId, at, durationMs, failed: spec.failed ?? false });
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

test("a run whose last model call was cut off ended without an answer, read by its finish reasons", () => {
  const { runs, found } = find(withDriver());
  const cut = withDriver().filter((spec) => spec.cut).length;
  assert.equal(found.instances.length, cut);
  const facts = found.facts.get(KEY)!;
  assert.equal(facts.noAnswerRuns, cut);
  assert.equal(facts.answeredRuns, runs.length - cut);
  assert.equal(facts.endingsRead, "finish_reason");
});

test("a finish reason that names the abort is enough alone", () => {
  const { found } = find(withDriver((spec) => ({ ...spec, cutReason: "aborted" })));
  assert.equal(found.instances.length, withDriver().filter((spec) => spec.cut).length);
});

test("a run with an error is a failure, not a run without an answer, and is left out of the runs read", () => {
  const specs = withDriver((spec, i) =>
    spec.cut && i % 2 === 0 ? { ...spec, failed: true } : spec,
  );
  const facts = find(specs).found.facts.get(KEY)!;
  const failed = specs.filter((spec) => spec.failed).length;
  assert.ok(failed > 0);
  assert.equal(facts.noAnswerRuns, specs.filter((spec) => spec.cut).length - failed);
  assert.equal(facts.runs, specs.length - failed);
});

/** The same runs, with no finish reason on any model call. */
const withoutFinishReasons = (rows: readonly ProblemEventRow[]) =>
  rows.map((one) => (one.type === MODEL_CALL_TYPE ? { ...one, finishReason: null } : one));

test("where no model call reports a finish reason, a last model call with no output tokens ended without an answer", () => {
  const specs = withDriver();
  const { runs, rows } = project(specs);
  const found = detectNoAnswerRuns(runs, buildTimelines(withoutFinishReasons(rows)));
  assert.equal(found.instances.length, specs.filter((spec) => spec.cut).length);
  const facts = found.facts.get(KEY)!;
  assert.equal(facts.endingsRead, "tokens");
  assert.equal(facts.limitMs, LIMIT);
  assert.equal(facts.driverKind, "calls");
});

test("no finish reasons and too few runs with output tokens: no tokens proves nothing, so nothing is said", () => {
  const { runs, rows } = project(withDriver());
  // A quarter of the runs report no usage at all.
  const quiet = new Set(runs.filter((_, i) => i % 4 === 1).map((run) => run.traceId));
  const thin = withoutFinishReasons(rows).map((one) =>
    one.type === MODEL_CALL_TYPE && quiet.has(one.traceId ?? "")
      ? { ...one, outputTokens: null }
      : one,
  );
  assert.equal(detectNoAnswerRuns(runs, buildTimelines(thin)).instances.length, 0);
});

test("quiet where the export reports neither finish reasons nor tokens", () => {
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

test("the issue is shown as Ended without an answer, under Errors, with its limit and its driver", () => {
  const { runs, rows } = project(withDriver());
  const analysis = analyzeProblems(rows, { requireEvidence: true, runs });
  const issue = analysis.problems.find((problem) => problem.kind === "run_no_answer");
  assert.ok(issue, "shown");
  assert.equal(problemLabel(issue), "Ended without an answer");
  assert.equal(problemGroup(issue), "errors");
  assert.equal(issue.severity, "high");
  assert.match(
    problemSummary(issue),
    /^\d+ runs of \d+ ended without an answer, \d+ at 45 seconds; of runs with \d+ or more tool calls, .+ end this way, against .+ of the others\.$/,
  );
  assert.match(
    issue.evidence!.cause,
    /^Of \d+ runs with \d+ or more tool calls, .+ ended without an answer/,
  );
  assert.match(issue.evidence!.control, /^A run counts when its last model call was cut off/);
  assert.match(issue.evidence!.control, / 0 took 45 s or longer\.$/);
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

test("read by output tokens, the issue says how it read the runs", () => {
  const { runs, rows } = project(withDriver());
  const analysis = analyzeProblems(withoutFinishReasons(rows), { requireEvidence: true, runs });
  const issue = analysis.problems.find((problem) => problem.kind === "run_no_answer")!;
  assert.match(issue.evidence!.control, /^The project reports no finish reasons/);
});

test("not read without the evidence check, or without runs", () => {
  const { runs, rows } = project(withDriver());
  const has = (options: Parameters<typeof analyzeProblems>[1]) =>
    analyzeProblems(rows, options).problems.some((problem) => problem.kind === "run_no_answer");
  assert.equal(has({ runs }), false);
  assert.equal(has({ requireEvidence: true }), false);
});
