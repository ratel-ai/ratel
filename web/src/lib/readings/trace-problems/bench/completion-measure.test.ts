import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { test } from "node:test";
import { ENDING_READERS, readEndings } from "@/lib/readings/trace-signals/outcomes/endings";
import { answerCut } from "@/lib/readings/trace-signals/outcomes/endings/answer-cut";
import { noAnswer } from "@/lib/readings/trace-signals/outcomes/endings/no-answer";
import { FUSION_CAUSES, type FusionCause } from "@/lib/readings/trace-signals/outcomes/kinds";
import { detectCallCircles, detectRepeatedCalls } from "../detect-session";
import { buildTimelines } from "../timeline";
import type { SessionTimeline } from "../types";
import { type BenchWindow, buildBench } from "./cases";
import { readerInputs } from "./completion-inputs";

/**
 * Task completion on the bench before and after the new silent causes: the
 * same sessions read with the two readers of rule version 3 (`no_answer`,
 * `answer_cut`) and with every reader of version 4. Each bench session is one
 * turn and one task. A session the trace already fails (its run failed, no
 * call worked, or its last call failed) is not completed either way; any
 * other is completed unless a reader finds a silent cause.
 *
 * A clean control (a session with no fault planted, a look-alike, or any
 * session of a control window) must stay completed with every reader. Two
 * control windows are controls of an Agent health issue and not of task
 * completion, so their sessions are not clean here (`NOT_CLEAN`).
 *
 * `BENCH_COMPLETION_OUT=<path>` writes the counts as JSON for the report.
 */

const BEFORE = [noAnswer, answerCut];

/**
 * Control windows whose sessions are not clean for task completion, by the
 * window id after the domain:
 *   empty-answer  every fifth run ends on an empty answer: planted for
 *                 `empty_answer` (Agent health names no issue there)
 *   growth-alike  a look-alike of context growth whose runs repeat a call or
 *                 go in a circle and stop with no answer: the loops Agent
 *                 health names there are the `looped_out` turns
 */
const NOT_CLEAN = new Set(["empty-answer", "growth-alike"]);

/** The rules' reading of a session from its calls alone (`fusion.ts`): a call worked, and the last call that ended did not fail. */
function traceCompleted(timeline: SessionTimeline, runFailed: boolean): boolean {
  const ended = [...timeline.calls]
    .filter((call) => call.outcome !== "unfinished")
    .sort((a, b) => a.at - b.at);
  return !runFailed && ended.at(-1)?.outcome === "ok";
}

interface Read {
  windowId: string;
  sessionId: string;
  control: boolean;
  traceCompleted: boolean;
  before: FusionCause | null;
  after: FusionCause | null;
}

async function readWindow(window: BenchWindow): Promise<Read[]> {
  const { timelines, turns, context } = readerInputs(window);
  const [before, after] = await Promise.all([
    readEndings(turns, context, BEFORE),
    readEndings(turns, context, ENDING_READERS),
  ]);
  const truth = new Map(window.sessions.map((one) => [one.sessionId, one]));
  const cleanWindow = !NOT_CLEAN.has(window.id.slice(window.domain.length + 1));
  return timelines.map((timeline) => {
    const one = truth.get(timeline.sessionId);
    return {
      windowId: window.id,
      sessionId: timeline.sessionId,
      control:
        (window.role === "control" && cleanWindow) || (one !== undefined && one.kind === null),
      traceCompleted: traceCompleted(
        timeline,
        context.runs.get(timeline.sessionId)?.failed ?? false,
      ),
      before: before.byTurn.get(timeline.sessionId) ?? null,
      after: after.byTurn.get(timeline.sessionId) ?? null,
    };
  });
}

let reads: Promise<Read[]> | null = null;
const allReads = () => {
  reads ??= Promise.all(buildBench().map(readWindow)).then((all) => all.flat());
  return reads;
};

test("every clean control of the bench stays completed with every silent-cause reader", async () => {
  const controls = (await allReads()).filter((one) => one.control);
  assert.ok(controls.length > 500, String(controls.length));
  const failed = controls.filter((one) => one.after !== null);
  assert.deepEqual(
    failed.map((one) => `${one.windowId} ${one.sessionId} ${one.after}`),
    [],
  );
});

test("the growth look-alike's looped_out turns are the loops Agent health names there", async () => {
  const all = await allReads();
  for (const window of buildBench().filter((one) => one.id.endsWith("/growth-alike"))) {
    const named = buildTimelines(window.rows)
      .filter(
        (timeline) => detectRepeatedCalls(timeline).length + detectCallCircles(timeline).length > 0,
      )
      .map((timeline) => timeline.sessionId);
    const looped = all
      .filter((one) => one.windowId === window.id && one.after === "looped_out")
      .map((one) => one.sessionId);
    assert.ok(named.length > 0, window.id);
    assert.deepEqual(looped.sort(), named.sort(), window.id);
  }
});

test("the new readers only add causes: a session rule version 3 failed fails the same way", async () => {
  for (const one of await allReads())
    if (one.before !== null)
      assert.equal(one.after, one.before, `${one.windowId} ${one.sessionId}`);
});

test("the before and after counts per cause", async () => {
  const all = await allReads();
  const completed = (pick: (one: Read) => FusionCause | null) =>
    all.filter((one) => one.traceCompleted && pick(one) === null).length;
  const perCause = Object.fromEntries(
    FUSION_CAUSES.map((cause) => {
      const found = all.filter((one) => one.after === cause);
      const flipped = found.filter((one) => one.traceCompleted && one.before === null);
      return [
        cause,
        {
          turns: found.length,
          before: all.filter((one) => one.before === cause).length,
          flipped: flipped.length,
          controls: found.filter((one) => one.control).length,
          // Turns it changed from completed when there are any, else turns it named.
          samples: (flipped.length > 0 ? flipped : found)
            .slice(0, 3)
            .map((one) => `${one.windowId} · ${one.sessionId}`),
        },
      ];
    }),
  );
  const out = {
    sessions: all.length,
    controls: all.filter((one) => one.control).length,
    traceFailed: all.filter((one) => !one.traceCompleted).length,
    completedBefore: completed((one) => one.before),
    completedAfter: completed((one) => one.after),
    perCause,
  };
  assert.ok(out.completedAfter <= out.completedBefore);
  const flips = Object.values(perCause).reduce((sum, one) => sum + one.flipped, 0);
  assert.equal(out.completedBefore - out.completedAfter, flips);
  const path = process.env.BENCH_COMPLETION_OUT?.trim();
  if (path) writeFileSync(path, `${JSON.stringify(out, null, 2)}\n`);
});
