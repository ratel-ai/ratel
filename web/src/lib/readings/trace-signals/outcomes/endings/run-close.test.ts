import assert from "node:assert/strict";
import { test } from "node:test";
import { ENDING_READERS, readEndings } from "@/lib/readings/trace-signals/outcomes/endings";
import type {
  EndingContext,
  EndingTurn,
} from "@/lib/readings/trace-signals/outcomes/endings/types";
import type { RunEndings } from "@/lib/readings/trace-signals/outcomes/run-queries";
import { continuedRuns } from "@/lib/readings/trace-signals/signals/continued";
import {
  answeredAtEnd,
  endingUnreported,
  runEndedWithoutAnswer,
} from "@/lib/readings/trace-signals/signals/cut-off";

/**
 * How a run closed, read the same whatever the SDK writes: one span over the
 * whole run, a usage record per model at the end, or calls with no usage at all.
 */

const T0 = Date.UTC(2026, 8, 1, 9);

const call = (
  at: number,
  over: {
    tookMs?: number;
    finishReason?: string | null;
    outputTokens?: number | null;
    failed?: boolean;
  } = {},
) => ({ at: T0 + at, finishReason: null, outputTokens: null, failed: false, ...over });

const LOOP = { kind: "repeated_call" as const, toolIds: ["search"], start: 1, lastAt: T0 + 30_000 };

const read = (
  runs: Record<string, RunEndings>,
  turns: EndingTurn[],
  over: Partial<EndingContext> = {},
) =>
  readEndings(
    turns,
    {
      projectId: "p-1",
      runs: new Map(Object.entries(runs)),
      endingsRead: "finish_reason",
      ...over,
    },
    ENDING_READERS,
  );

const turn = (runId: string, over: Partial<EndingTurn> = {}): EndingTurn => ({
  turnId: `turn-${runId}`,
  sessionId: "s-1",
  runId,
  ...over,
});

test("one model span over the whole run answered after its loop: no failure", async () => {
  const whole = { tookMs: 40_000, finishReason: "stop", outputTokens: 300 };
  const found = await read({ answered: { calls: [call(0, whole)], failed: false } }, [
    turn("answered", { loop: LOOP }),
  ]);
  assert.deepEqual([...found.byTurn], []);
});

test("the same span stopped by its caller is no_answer, loop or not; one that ended before the loop's last call is looped_out", async () => {
  const found = await read(
    {
      cut: { calls: [call(0, { tookMs: 45_000, finishReason: "aborted" })], failed: false },
      capped: {
        calls: [call(0, { tookMs: 9_000, finishReason: "tool_calls", outputTokens: 20 })],
        failed: false,
      },
    },
    [turn("cut", { loop: LOOP }), turn("capped", { loop: LOOP })],
  );
  assert.deepEqual(Object.fromEntries(found.byTurn), {
    "turn-cut": "no_answer",
    "turn-capped": "looped_out",
  });
});

test("usage records written together at the end: one that holds output shows the answer, in any order", () => {
  const records = [
    call(20_000, { outputTokens: 1_700 }),
    call(20_004, { outputTokens: 0 }),
    call(20_009),
  ];
  for (const calls of [records, [...records].reverse()]) {
    assert.equal(answeredAtEnd(calls), true);
    assert.equal(runEndedWithoutAnswer(calls, "tokens"), false);
    assert.equal(endingUnreported(calls, "tokens"), false);
  }
  // Output well before the end is an earlier step, not the answer.
  const early = [call(0, { outputTokens: 50 }), call(20_000, { outputTokens: 0 })];
  assert.equal(runEndedWithoutAnswer(early, "tokens"), true);
});

test("read by tokens, a last call that sent no output count can't tell, and one that sent 0 is no_answer", async () => {
  const found = await read(
    {
      silent: { calls: [call(0, { outputTokens: 40 }), call(20_000)], failed: false },
      zero: { calls: [call(0), call(20_000, { outputTokens: 0 })], failed: false },
    },
    [turn("silent"), turn("zero")],
    { endingsRead: "tokens" },
  );
  assert.deepEqual([...found.byTurn], [["turn-zero", "no_answer"]]);
  assert.deepEqual([...found.doubts.keys()], ["turn-silent"]);
});

test("a run the session went on from at once can't tell; the same end with nothing after it is tool_pending", async () => {
  const pending = (at: number): RunEndings => ({
    calls: [call(at, { finishReason: "tool-calls", outputTokens: 200 })],
    failed: false,
    span: { at: T0 + at, durationMs: 4_000, lastActiveAt: null },
  });
  const found = await read(
    { aside: pending(0), next: pending(9_000), alone: pending(0) },
    [turn("aside"), turn("next"), turn("alone", { sessionId: "s-2" })],
    {
      toolCalls: async () =>
        new Map([
          ["other", [{ toolId: "save_item", traceId: null, at: T0, ok: true, resultError: null }]],
        ]),
      pendingTools: async (ids) => new Map(ids.map((id) => [id, ["save_item"]])),
    },
  );
  assert.deepEqual([...found.byTurn.keys()].sort(), ["turn-alone", "turn-next"]);
  assert.deepEqual([...found.doubts.keys()], ["turn-aside"]);
});

test("a run is continued by the next run of its own session, started in it or within 30 s of its end", () => {
  const run = (runId: string, sessionId: string, at: number, endAt: number) => ({
    runId,
    sessionId,
    at,
    endAt,
  });
  assert.deepEqual(
    [
      ...continuedRuns([
        run("overlapped", "a", 0, 10_000),
        run("late", "a", 5_000, 12_000),
        run("after", "a", 50_000, 60_000),
        run("just", "b", 0, 1_000),
        run("then", "b", 31_000, 32_000),
        run("other", "c", 0, 1_000),
      ]),
    ],
    ["overlapped", "just"],
  );
});
