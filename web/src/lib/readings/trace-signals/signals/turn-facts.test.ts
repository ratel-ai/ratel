import assert from "node:assert/strict";
import { test } from "node:test";
import type { ClosedTurn } from "@/lib/ledger/closed-turns";
import { detectInTurn } from "@/lib/readings/trace-signals/self-corrections/detect";
import { fresh, signalTurns, statsOf } from "@/lib/readings/trace-signals/signals/test-fixtures";
import {
  callRounds,
  classifyOtelTurnShape,
  classifyTurnShape,
  isInvoke,
  turnWaste,
} from "@/lib/readings/trace-signals/signals/turn-facts";
import type { SignalTurn } from "./types";

/**
 * The per-turn readings that count retries read them from the
 * self-corrections module: the "Wasted calls" retries, the `retry` and
 * OpenTelemetry shapes, and `error_loop`'s retries all agree with
 * `retry_after_error`, `switch_after_error` and `gave_up_after_error`.
 */

const TURNS = signalTurns([
  fresh().invoke("a").error("a").invoke("a"),
  fresh().invoke("a").error("a").invoke("b").invoke("a"),
  fresh().invoke("a").error("a").invoke("a").error("a").invoke("a").error("a"),
  fresh().invoke("a").invoke("a").invoke("b"),
  fresh().invoke("a").error("a").invoke("b").error("b"),
  fresh().search(["a"]).invoke("a").search(["a"]).invoke("a"),
  fresh().skill("s").gatewayError("g").gatewayInvoke("g"),
  fresh().invoke("a").invoke("b").invoke("c"),
]);

const retriesOf = (steps: Parameters<typeof detectInTurn>[0]) =>
  detectInTurn(steps).filter((e) => e.kind === "retry_after_error");

test("wasted-call retries are the module's retries after an error; the other calls again are repeats", () => {
  for (const turn of TURNS) {
    const waste = turnWaste(turn, 0);
    assert.equal(waste.retries, retriesOf(turn.steps).length, turn.id);
    assert.ok(waste.repeats >= 0, turn.id);
  }
  assert.deepEqual(
    turnWaste(TURNS[1]!, 0),
    { repeats: 0, retries: 1, noFollow: 0 },
    "a switched away, then retried",
  );
  assert.deepEqual(
    turnWaste(TURNS[2]!, 0),
    { repeats: 0, retries: 2, noFollow: 0 },
    "two failures retried, the last one not",
  );
  assert.deepEqual(
    turnWaste(TURNS[3]!, 0),
    { repeats: 1, retries: 0, noFollow: 0 },
    "an ok call repeated is a repeat",
  );
});

test("calls of one tool issued together are one round, not repeats", () => {
  // One agent records each worker's hours with its own call, all in one
  // model step: back to back, with no model round trip between them.
  const [fanOut, rounds] = signalTurns([
    fresh({ stepMs: 50 }).invoke("upsert").invoke("upsert").invoke("upsert"),
    fresh().invoke("upsert").invoke("upsert").invoke("upsert"),
  ]);
  assert.deepEqual(turnWaste(fanOut!, 0), { repeats: 0, retries: 0, noFollow: 0 }, "one batch");
  assert.deepEqual(
    turnWaste(rounds!, 0),
    { repeats: 2, retries: 0, noFollow: 0 },
    "three rounds, a second apart",
  );
  assert.equal(callRounds(fanOut!.steps.filter(isInvoke)), 1);
  assert.equal(callRounds(rounds!.steps.filter(isInvoke)), 3);
});

test("the retry shape is a turn with a retry after an error", () => {
  for (const turn of TURNS) {
    const shape = classifyTurnShape(turn);
    if (retriesOf(turn.steps).length > 0) assert.equal(shape, "retry", turn.id);
    else assert.notEqual(shape, "retry", turn.id);
  }
});

test("the OpenTelemetry shapes are give-up, switch and retry after an error, in that order", () => {
  const shapes = TURNS.map((turn) => classifyOtelTurnShape(turn));
  assert.deepEqual(shapes, [
    "otel_retry",
    "otel_switched",
    "otel_failed",
    "otel_chain",
    "otel_failed",
    "otel_chain",
    "otel_retry",
    "otel_chain",
  ]);
});

test("error_loop's retries per tool are the module's retries after an error", () => {
  const stats = statsOf(TURNS);
  const byTool = new Map<string, number>();
  for (const turn of TURNS)
    for (const event of retriesOf(turn.steps))
      byTool.set(event.tool!, (byTool.get(event.tool!) ?? 0) + 1);
  for (const entry of stats.entries.values()) {
    const node = entry.targetType === "skill" ? `skill:${entry.id}` : entry.id;
    assert.equal(entry.retries, byTool.get(node) ?? 0, entry.key);
  }
  assert.equal(stats.entries.get("tool:a")?.retries, 4);
});

test("wait and planning calls again make no Repeat shape and no wasted repeat (RP-1801)", () => {
  for (const tool of [
    "wait_for_chat",
    "AskUserQuestion",
    "mcp__tasks__TaskCreate",
    "update_plan",
  ]) {
    const [again] = signalTurns([fresh().search([tool]).invoke(tool).invoke(tool).invoke(tool)]);
    assert.equal(turnWaste(again!, 0).repeats, 0, tool);
    assert.notEqual(classifyTurnShape(again!), "repeat", tool);
  }
});

test("framework bookkeeping calls again are no wasted repeats; another tool's are", () => {
  const [tasks, plain, failing] = signalTurns([
    fresh()
      .invoke("TaskCreate")
      .invoke("TaskCreate")
      .invoke("TaskCreate")
      .invoke("TaskCreate")
      .invoke("TaskCreate"),
    fresh().invoke("note").invoke("note").invoke("note"),
    fresh().invoke("Bash").error("Bash").invoke("Bash").invoke("note").invoke("note"),
  ]);
  assert.deepEqual(turnWaste(tasks!, 0), { repeats: 0, retries: 0, noFollow: 0 });
  assert.equal(turnWaste(plain!, 0).repeats, 2);
  const mixed = turnWaste(failing!, 0);
  assert.equal(mixed.retries, 1, "a framework tool's retry after an error still counts");
  assert.equal(mixed.repeats, 1, "and does not eat another tool's repeat");
});

test("a turn whose search went out as experiment events is not blind (RP-1801)", () => {
  const [ran] = signalTurns([fresh().invoke("create_ticket")]);
  assert.equal(classifyTurnShape(ran!), "blind", "no search, no experiment: blind");
  assert.equal(
    classifyTurnShape({ ...ran!, searchedByExperiment: true }),
    null,
    "a shadow arm searched without a search event: its shape is not measured",
  );
});

/**
 * The ledger's closed-turn reader (owned, L3) and the detectors' turn shape (mirrored from
 * upstream, L4) are two declarations of one thing. That every closed turn is a signal turn
 * is checked at compile time here, so a drift in either file fails typecheck instead of a
 * job. (The detectors also accept drafts without `endedBy`, so the reverse need not hold.)
 */
test("a closed turn from the ledger is a signal turn", () => {
  const closed = {} as ClosedTurn;
  const signal: SignalTurn = closed;
  assert.equal(signal, closed);
});
