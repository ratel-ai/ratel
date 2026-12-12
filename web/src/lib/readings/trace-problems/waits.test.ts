import assert from "node:assert/strict";
import { test } from "node:test";
import { analyzeProblems } from "./analyze";
import { TEST_T0, testSession } from "./testing";
import { resolveProblemThresholds } from "./thresholds";
import { buildTimelines } from "./timeline";
import type { ProblemEventRow } from "./types";
import { delegatingTools, delegationCounts, waitingTools } from "./waits";

/**
 * Tools whose time is not theirs: one that hands the work to a sub-agent is
 * read from the run (a model call starts while it runs), one that waits is
 * named by the caller. Neither is read as a tool that got slower.
 */

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const BLANK = {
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
};

/** One run as the OTel lane leaves it: a row per call, stamped at its start, with its run. */
function run(id: string, startAt: number, withRun = true) {
  const rows: ProblemEventRow[] = [];
  let n = 0;
  const base = { ...BLANK, sessionId: id, ...(withRun ? { traceId: id } : {}) };
  const api = {
    rows,
    /** A tool call from `at` ms into the run, for `ms`. */
    call(toolId: string, at: number, ms: number) {
      n += 1;
      rows.push({
        ...base,
        id: `${id}-${n}`,
        type: "invoke_end",
        at: startAt + at,
        toolId,
        tookMs: ms,
      });
      return api;
    },
    /** A model call that starts `at` ms into the run and takes `ms`. */
    model(at: number, traceId?: string, ms = 800) {
      n += 1;
      rows.push({
        ...base,
        ...(traceId ? { traceId } : {}),
        id: `${id}-${n}`,
        type: "otlp_model_call",
        at: startAt + at,
        tookMs: ms,
        model: "m",
        inputTokens: 100,
        outputTokens: 10,
      });
      return api;
    },
  };
  return api;
}

const timelinesOf = (runs: { rows: ProblemEventRow[] }[]) =>
  buildTimelines(runs.flatMap((one) => one.rows));

test("a tool delegates when a model call of the same run starts while it runs, in half of its timed calls or more", () => {
  // The agent's step, then `research` for 20 s with a sub-agent's two model calls and its `fetch` inside, then the next step.
  const runs = Array.from({ length: 6 }, (_, i) =>
    run(`r${i}`, TEST_T0 + i * HOUR)
      .model(0)
      .call("research", 1_000, 20_000)
      .model(1_500)
      .call("fetch", 3_000, 2_000)
      .model(5_500)
      .model(21_500)
      .call("save", 23_000, 400)
      .model(24_000),
  );
  const timelines = timelinesOf(runs);
  assert.deepEqual([...delegatingTools(timelines)], ["research"]);
  assert.deepEqual(Object.fromEntries(delegationCounts(timelines)), {
    research: { timed: 6, delegated: 6 },
    fetch: { timed: 6, delegated: 0 },
    save: { timed: 6, delegated: 0 },
  });
});

test("a tool a sub-agent uses is not read as delegating: the model call belongs to the call around it", () => {
  // `fetch` runs inside `research` while the sub-agent's next model call starts: the outer call takes it.
  const runs = Array.from({ length: 6 }, (_, i) =>
    run(`r${i}`, TEST_T0 + i * HOUR)
      .model(0)
      .call("research", 1_000, 20_000)
      .call("fetch", 3_000, 4_000)
      .model(4_000)
      .model(21_500),
  );
  assert.deepEqual([...delegatingTools(timelinesOf(runs))], ["research"]);
});

test("a model call that outlasts the tool call is another branch at work, not the tool's sub-agent", () => {
  // `guide` runs for 6 s while a model call of another branch starts inside it and ends 30 s later.
  const beside = Array.from({ length: 6 }, (_, i) =>
    run(`b${i}`, TEST_T0 + i * HOUR)
      .model(0)
      .call("guide", 1_000, 6_000)
      .model(3_000, undefined, 30_000)
      .model(40_000),
  );
  assert.deepEqual([...delegatingTools(timelinesOf(beside))], []);
  assert.deepEqual(Object.fromEntries(delegationCounts(timelinesOf(beside))), {
    guide: { timed: 6, delegated: 0 },
  });
  // The same model call ending inside the tool call is the tool's own.
  const inside = Array.from({ length: 6 }, (_, i) =>
    run(`i${i}`, TEST_T0 + i * HOUR)
      .model(0)
      .call("guide", 1_000, 6_000)
      .model(3_000, undefined, 2_000)
      .model(40_000),
  );
  assert.deepEqual([...delegatingTools(timelinesOf(inside))], ["guide"]);
});

test("nothing is read without a run on the rows, from another run's model call, or from too few calls", () => {
  // The SDK lane: no run on the rows, so the time a row carries is not known to be a start.
  const sdk = Array.from({ length: 6 }, (_, i) =>
    run(`s${i}`, TEST_T0 + i * HOUR, false)
      .model(0)
      .call("research", 1_000, 20_000)
      .model(1_500),
  );
  assert.deepEqual([...delegatingTools(timelinesOf(sdk))], []);
  // A model call of another run of the same session starts inside.
  const other = Array.from({ length: 6 }, (_, i) =>
    run(`o${i}`, TEST_T0 + i * HOUR)
      .model(0)
      .call("research", 1_000, 20_000)
      .model(1_500, `elsewhere-${i}`),
  );
  assert.deepEqual([...delegatingTools(timelinesOf(other))], []);
  // Four calls are too few.
  const few = Array.from({ length: 4 }, (_, i) =>
    run(`f${i}`, TEST_T0 + i * HOUR)
      .model(0)
      .call("research", 1_000, 20_000)
      .model(1_500),
  );
  assert.deepEqual([...delegatingTools(timelinesOf(few))], []);
  // A model call that starts as the call ends is the agent's next step, not a sub-agent.
  const edge = Array.from({ length: 6 }, (_, i) =>
    run(`e${i}`, TEST_T0 + i * HOUR)
      .model(0)
      .call("lookup", 1_000, 2_000)
      .model(3_000),
  );
  assert.deepEqual([...delegatingTools(timelinesOf(edge))], []);
});

test("a tool that waits is the caller's to name; a tool that delegates is said to delegate, whatever its name", () => {
  const runs = Array.from({ length: 6 }, (_, i) =>
    run(`r${i}`, TEST_T0 + i * HOUR)
      .model(0)
      .call("ask_reviewer", 1_000, 20_000)
      .model(1_500)
      .model(21_500)
      .call("hold", 22_000, 90_000)
      .model(113_000)
      .call("save", 114_000, 400),
  );
  const seen: Record<string, number> = {};
  const waits = waitingTools(timelinesOf(runs), (toolId, took) => {
    seen[toolId] = took.length;
    return toolId === "hold" || toolId === "ask_reviewer";
  });
  assert.deepEqual(Object.fromEntries(waits), { ask_reviewer: "delegates", hold: "waits" });
  // The check is given every tool's finished calls, and is not asked about a tool already read.
  assert.deepEqual(seen, { hold: 6, save: 6 });
  assert.deepEqual([...waitingTools(timelinesOf(runs)).keys()], ["ask_reviewer"]);
});

const T = { ...resolveProblemThresholds({}), importantMinCalls: 5 };

/** A day of calls to one tool, as the window tests write it. */
function day(index: number, tool: string, failing: number, ms: number) {
  const session = testSession(`day-${index}`, TEST_T0 + index * DAY + 9 * HOUR);
  for (let k = 0; k < 20; k += 1)
    session.call(tool, {
      ms,
      gapMs: MIN,
      ...(k < failing ? { error: "Upstream rejected the request" } : {}),
    });
  return session;
}

test("a waiting tool is not read as slower, its failures are read as before, and without the option nothing changes", () => {
  // Slower every day from day 8 on, and failing more from the same day.
  const rows = Array.from({ length: 13 }, (_, i) =>
    day(
      i,
      "confirm_order",
      i < 8 ? (i % 3 === 0 ? 1 : 0) : 8,
      i >= 8 ? 6_000 : 300 + (i % 3) * 100,
    ),
  ).flatMap((session) => session.rows);
  const options = { thresholds: T, windowMs: 30 * DAY, requireEvidence: true };
  const ids = (analysis: ReturnType<typeof analyzeProblems>) =>
    analysis.problems.map((problem) => problem.id).filter((id) => id.startsWith("change_point:"));

  const before = analyzeProblems(rows, options);
  assert.deepEqual(ids(before).sort(), [
    "change_point:confirm_order|failures",
    "change_point:confirm_order|latency",
  ]);
  assert.equal(before.untimedTools, undefined);

  const skipped = analyzeProblems(rows, {
    ...options,
    waits: { check: (toolId) => toolId === "confirm_order" },
  });
  assert.deepEqual(ids(skipped), ["change_point:confirm_order|failures"]);
  assert.deepEqual(skipped.untimedTools, [{ toolId: "confirm_order", reason: "waits" }]);
  // Every other issue is as it was.
  const rest = (analysis: ReturnType<typeof analyzeProblems>) =>
    analysis.problems.filter((problem) => problem.id !== "change_point:confirm_order|latency");
  assert.deepEqual(rest(skipped), rest(before));

  // The option with no tool to leave out reads as without it.
  const none = analyzeProblems(rows, { ...options, waits: { check: () => false } });
  assert.deepEqual(none.problems, before.problems);
  assert.deepEqual(none.untimedTools, []);
});
