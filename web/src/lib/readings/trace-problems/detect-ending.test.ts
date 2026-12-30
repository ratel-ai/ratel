import assert from "node:assert/strict";
import { test } from "node:test";
import { analyzeProblems } from "./analyze";
import { telemetryCapabilities, telemetryGaps } from "./capabilities";
import { problemAdvice, problemLabel, problemSummary } from "./copy";
import { detectRunEndings } from "./detect-ending";
import { findSessionIssue } from "./session-issue";
import { buildTimelines, MODEL_CALL_TYPE } from "./timeline";
import type { ProblemEventRow, RunSummary } from "./types";

/** Runs that ended OK with nothing for the person: a tool asked for that never started, and an empty answer. */

const T0 = Date.UTC(2026, 10, 1);

const blank = {
  invocationId: null,
  toolId: null,
  tookMs: null,
  error: null,
  argsBytes: null,
  argHash: null,
  requestedToolId: null,
  model: "m",
  inputTokens: 900,
  outputTokens: null,
  costUsd: null,
};

interface Last {
  finishReason: string | null;
  outputTokens: number | null;
  reasoningTokens?: number;
  error?: string;
  /** A tool call that starts this long after the last model call. */
  toolAfter?: number;
}

/** `count` runs, each its own session: a model call, a tool call, and the last model call. */
function runsOf(
  last: Last,
  {
    count = 12,
    tools = true,
    failed = false,
    first = "tool_calls" as string | null,
    tag = "r",
  } = {},
): { rows: ProblemEventRow[]; runs: RunSummary[] } {
  const rows: ProblemEventRow[] = [];
  const runs: RunSummary[] = [];
  for (let i = 0; i < count; i += 1) {
    const at = T0 + i * 3_600_000;
    const base = { ...blank, sessionId: `${tag}-s${i}`, traceId: `${tag}-t${i}` };
    const { toolAfter, error = null, ...ending } = last;
    const model = (id: string, offset: number, fields: Partial<ProblemEventRow>) =>
      rows.push({
        ...base,
        id: `${tag}${i}-${id}`,
        type: MODEL_CALL_TYPE,
        at: at + offset,
        ...fields,
      });
    const tool = (id: string, offset: number) =>
      rows.push({
        ...base,
        id: `${tag}${i}-${id}`,
        type: "invoke_end",
        at: at + offset,
        toolId: "read_page",
        tookMs: 100,
      });
    model("m0", 0, { finishReason: first, outputTokens: 40 });
    if (tools) tool("c0", 500);
    model("m1", 1_000, { ...ending, error });
    if (toolAfter !== undefined) tool("c1", 1_000 + toolAfter);
    runs.push({ traceId: base.traceId, at, durationMs: 2_000, failed });
  }
  return { rows, runs };
}

const kindsOf = ({ rows, runs }: ReturnType<typeof runsOf>) => [
  ...new Set(detectRunEndings(runs, buildTimelines(rows)).instances.map((one) => one.kind)),
];

const PENDING: Last = { finishReason: "tool_calls", outputTokens: 30 };
const EMPTY: Last = { finishReason: "stop", outputTokens: 0 };

test("a run whose last model call asked for a tool that never started is one occurrence", () => {
  const { rows, runs } = runsOf(PENDING);
  const found = detectRunEndings(runs, buildTimelines(rows));
  assert.equal(found.instances.length, 12);
  assert.deepEqual(kindsOf({ rows, runs }), ["tool_pending"]);
  assert.equal(found.instances[0]!.traceId, "r-t0");
  assert.deepEqual(found.facts.get("tool_pending:runs"), {
    runs: 12,
    endedRuns: 12,
    endedRate: 1,
    lostMs: 24_000,
    scopeSessions: 12,
  });
});

test("tool_pending stays quiet: the tool started, the run or the call failed, or no run of the window has a tool call", () => {
  assert.deepEqual(kindsOf(runsOf({ ...PENDING, toolAfter: 0 })), [], "started with the call");
  assert.deepEqual(kindsOf(runsOf({ ...PENDING, toolAfter: 200 })), []);
  assert.deepEqual(kindsOf(runsOf(PENDING, { failed: true })), []);
  assert.deepEqual(kindsOf(runsOf({ ...PENDING, error: "overloaded" })), []);
  assert.deepEqual(kindsOf(runsOf(PENDING, { tools: false })), []);
});

test("an empty answer is 0 output tokens, or reasoning alone; both are told apart", () => {
  const none = runsOf(EMPTY, { tag: "a" });
  const reasoned = runsOf(
    { finishReason: "end_turn", outputTokens: 200, reasoningTokens: 200 },
    { count: 3, tag: "b" },
  );
  const rows = [...none.rows, ...reasoned.rows];
  const found = detectRunEndings([...none.runs, ...reasoned.runs], buildTimelines(rows));
  assert.equal(found.instances.length, 15);
  assert.equal(found.facts.get("empty_answer:runs")?.reasoningOnlyRuns, 3);
});

test("empty_answer stays quiet: text after the reasoning, no output count, an aborted call, or a run that failed", () => {
  assert.deepEqual(
    kindsOf(runsOf({ finishReason: "stop", outputTokens: 210, reasoningTokens: 200 })),
    [],
  );
  assert.deepEqual(kindsOf(runsOf({ finishReason: "stop", outputTokens: null })), []);
  assert.deepEqual(kindsOf(runsOf({ finishReason: "aborted", outputTokens: 0 })), []);
  assert.deepEqual(kindsOf(runsOf(EMPTY, { failed: true })), []);
});

test("a run another issue tells the ending of is left out", () => {
  const { rows, runs } = runsOf(PENDING);
  const found = detectRunEndings(runs, buildTimelines(rows), new Set(["r-t0", "r-t1"]));
  assert.equal(found.instances.length, 10);
});

test("both are listed with their words, only where more is shown (coverage)", () => {
  const pending = runsOf(PENDING, { tag: "p" });
  const empty = runsOf(EMPTY, { tag: "e" });
  const rows = [...pending.rows, ...empty.rows];
  const options = { requireEvidence: true, runs: [...pending.runs, ...empty.runs] };
  const kinds = ["tool_pending", "empty_answer"];
  const plain = analyzeProblems(rows, options).problems.map((one) => one.kind);
  assert.ok(!plain.some((kind) => kinds.includes(kind)));
  const { problems } = analyzeProblems(rows, { ...options, coverage: true });
  const of = (kind: string) => problems.find((one) => one.kind === kind)!;
  assert.equal(problemLabel(of("tool_pending")), "Stopped before a tool ran");
  assert.equal(
    problemSummary(of("tool_pending")),
    "12 runs of 24 asked for a tool and stopped before it ran, with no answer.",
  );
  assert.match(problemAdvice(of("tool_pending")), /step limit/);
  assert.equal(problemLabel(of("empty_answer")), "Ended on an empty answer");
  assert.equal(problemSummary(of("empty_answer")), "12 runs of 24 ended with no visible text.");
  assert.match(problemAdvice(of("empty_answer")), /ask the model again/);
  for (const kind of kinds) {
    assert.equal(of(kind).tier, "supported");
    assert.equal(of(kind).evidence?.change.owner, "agent_setup");
  }
});

test("a run cut at its output limit before it stopped is listed once, as how it ended", () => {
  const { rows, runs } = runsOf(PENDING, { first: "length" });
  const options = { requireEvidence: true, coverage: true, runs };
  const kinds = analyzeProblems(rows, options).problems.map((one) => one.kind);
  assert.ok(kinds.includes("tool_pending"));
  assert.ok(!kinds.includes("answer_truncated"));
});

test("a session page marks the calls of the run that ended this way", () => {
  const [timeline] = buildTimelines(runsOf(EMPTY, { count: 1 }).rows);
  assert.deepEqual(findSessionIssue(timeline!, "empty_answer:runs")?.eventIds, ["r0-c0"]);
  assert.equal(findSessionIssue(timeline!, "tool_pending:runs"), null);
});

test("without finish reasons or output counts nothing is read, and the gap says so", () => {
  const read = runsOf({ finishReason: null, outputTokens: null }, { count: 120, first: null });
  assert.deepEqual(kindsOf(read), []);
  const gaps = (rows: readonly ProblemEventRow[]) =>
    telemetryGaps(telemetryCapabilities(buildTimelines(rows))).map((gap) => gap.key);
  assert.ok(gaps(read.rows).includes("finish_reasons"));
  assert.ok(!gaps(read.rows).includes("output_usage"), "the first call of each reports its tokens");
  assert.ok(
    gaps(read.rows.map((row) => ({ ...row, outputTokens: null }))).includes("output_usage"),
  );
  assert.ok(!gaps(runsOf(EMPTY, { count: 120 }).rows).includes("finish_reasons"));
});

test("an occurrence lasts to the run's last call, also where the run's own span closed at once", () => {
  const { rows, runs } = runsOf(PENDING);
  const endOf = (durationMs: number) =>
    detectRunEndings(
      runs.map((run) => ({ ...run, durationMs })),
      buildTimelines(rows),
    ).instances[0]!.endAt - T0;
  assert.equal(endOf(0), 1_000);
  assert.equal(endOf(2_000), 2_000, "the span's own end, when it is later");
});
