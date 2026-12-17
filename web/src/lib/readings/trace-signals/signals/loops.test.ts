import assert from "node:assert/strict";
import { test } from "node:test";
import {
  detectCallCircles,
  detectRepeatedCalls,
} from "@/lib/readings/trace-problems/detect-session";
import { testSession } from "@/lib/readings/trace-problems/testing";
import { resolveProblemThresholds } from "@/lib/readings/trace-problems/thresholds";
import { buildTimelines } from "@/lib/readings/trace-problems/timeline";
import {
  callCircleStreaks,
  endedInLoop,
  type LoopCall,
  repeatedCallStreaks,
} from "@/lib/readings/trace-signals/signals/loops";

/** The streak rules Agent health and task completion share (`signals/loops.ts`). */

const T = resolveProblemThresholds({});

/** Calls one after another, a second apart, each 100 ms. */
const callsOf = (...tools: Array<string | [string, "error"]>): LoopCall[] =>
  tools.map((tool, i) => ({
    toolId: typeof tool === "string" ? tool : tool[0],
    at: i * 1_000,
    outcome: typeof tool === "string" ? "ok" : tool[1],
    tookMs: 100,
  }));

test("a repeated call is one tool called the threshold's times in a row; fewer is none", () => {
  assert.deepEqual(repeatedCallStreaks(callsOf("a", "s", "s", "s", "s", "b"), T), [
    { start: 1, end: 4, members: [1, 2, 3, 4] },
  ]);
  assert.deepEqual(repeatedCallStreaks(callsOf("s", "s", "s"), T), []);
});

test("calls fanned out in parallel are one step, not a repeat", () => {
  const parallel: LoopCall[] = [0, 1, 2, 3].map(() => ({
    toolId: "s",
    at: 0,
    outcome: "ok",
    tookMs: 500,
  }));
  assert.deepEqual(repeatedCallStreaks(parallel, T), []);
});

test("a circle is two or three tools in the same order, three times in a row", () => {
  assert.deepEqual(callCircleStreaks(callsOf("x", "a", "b", "a", "b", "a", "b"), T), [
    { start: 1, end: 6, pattern: ["a", "b"], repeats: 3 },
  ]);
  assert.deepEqual(callCircleStreaks(callsOf("a", "b", "a", "b"), T), []);
});

test("a run whose calls end inside a repeated call ended in a loop", () => {
  assert.deepEqual(endedInLoop(callsOf("plan", "s", "s", "s", "s"), T), {
    kind: "repeated_call",
    toolIds: ["s"],
    start: 1,
    lastAt: 4_000,
  });
});

test("a run whose calls end going in a circle ended in a loop", () => {
  assert.deepEqual(endedInLoop(callsOf("a", "b", "a", "b", "a", "b", "a"), T), {
    kind: "call_circle",
    toolIds: ["a", "b"],
    start: 0,
    lastAt: 6_000,
  });
});

test("a loop the agent left for a new call that worked is not read", () => {
  assert.equal(endedInLoop(callsOf("s", "s", "s", "s", "save"), T), null);
  assert.equal(endedInLoop(callsOf("a", "b", "a", "b", "a", "b", "save"), T), null);
});

test("a new call that failed after the loop does not get the run out of it", () => {
  assert.equal(
    endedInLoop(callsOf("s", "s", "s", "s", ["save", "error"]), T)?.kind,
    "repeated_call",
  );
});

test("no streak, or no call, is no loop", () => {
  assert.equal(endedInLoop(callsOf("a", "b", "c", "a"), T), null);
  assert.equal(endedInLoop([], T), null);
});

test("Agent health finds the same streaks on the same session's calls", () => {
  const repeated = buildTimelines(testSession("r").call("plan").calls(5, "search").rows)[0]!;
  assert.equal(detectRepeatedCalls(repeated, T).length, 1);
  assert.equal(endedInLoop(repeated.calls, T)?.kind, "repeated_call");

  const circle = testSession("c");
  for (let i = 0; i < 3; i += 1) circle.call("read").call("write");
  const circled = buildTimelines(circle.rows)[0]!;
  assert.equal(detectCallCircles(circled, T).length, 1);
  assert.equal(endedInLoop(circled.calls, T)?.kind, "call_circle");

  const left = buildTimelines(testSession("l").calls(5, "search").call("save").rows)[0]!;
  assert.equal(detectRepeatedCalls(left, T).length, 1);
  assert.equal(endedInLoop(left.calls, T), null);
});
