import assert from "node:assert/strict";
import { test } from "node:test";
import { analyzeTurns } from "@/lib/readings/trace-signals/signals/analyze";
import { searchedByExperiment } from "@/lib/readings/trace-signals/signals/experiment-search";
import {
  contextFor,
  fresh,
  signalTurns,
  times,
} from "@/lib/readings/trace-signals/signals/test-fixtures";

/**
 * RP-1801: a shadow experiment sends its search as `experiment_*` events, not as a search step,
 * so its turns ran a tool "without searching". They are not blind.
 */

test("a turn with an experiment event in its session, from a minute before it to its end, searched", () => {
  const [turn] = signalTurns([fresh({ session: "s-1" }).invoke("create_ticket")]);
  const start = turn!.startedAt.getTime();
  const at = (ms: number) => new Map([["s-1", [ms]]]);
  assert.equal(searchedByExperiment(turn!, at(start - 30_000)), true);
  assert.equal(searchedByExperiment(turn!, at(turn!.endedAt.getTime())), true);
  assert.equal(searchedByExperiment(turn!, at(start - 120_000)), false, "too early");
  assert.equal(searchedByExperiment(turn!, new Map([["s-2", [start]]])), false, "other session");
  assert.equal(searchedByExperiment(turn!, undefined), false);
});

test("healthFixedWindow: the Blind shape leaves out turns searched by an experiment arm; off, they stay blind", () => {
  const turns = signalTurns(times(10, (i) => fresh({ session: `s-${i}` }).invoke("create_ticket")));
  const experiment = new Map(
    turns.slice(0, 6).map((turn) => [turn.sessionId, [turn.startedAt.getTime() - 1_000]]),
  );
  const context = { ...contextFor(turns), experimentSearches: experiment };
  const blindOf = (fixedWindow: boolean) =>
    analyzeTurns(turns, context, { fixedWindow }).summary.daily.reduce(
      (sum, day) => sum + day.shapes.blind,
      0,
    );
  assert.equal(blindOf(true), 4);
  assert.equal(blindOf(false), 10);
});
