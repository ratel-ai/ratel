import assert from "node:assert/strict";
import { test } from "node:test";
import { round4 } from "@/lib/readings/trace-signals/signals/build";
import { detectHealth } from "@/lib/readings/trace-signals/signals/detect-health";
import { wilsonLow } from "@/lib/readings/trace-signals/signals/severity";
import {
  contextFor,
  fresh,
  signalTurns,
  statsOf,
  times,
} from "@/lib/readings/trace-signals/signals/test-fixtures";
import type { CatalogEntryFact } from "@/lib/readings/trace-signals/signals/types";

const DAY_MS = 86_400_000;

function kinds(result: ReturnType<typeof detectHealth>, kind: string) {
  return result.signals.filter((s) => s.kind === kind);
}

test("error_loop fires on a tool failing twice in several turns", () => {
  const loop = () =>
    fresh().search(["link"]).invoke("link").error("link").invoke("link").error("link");
  const ok = () => fresh().search(["link"]).invoke("link");
  const turns = signalTurns([...times(3, loop), ...times(10, ok)]);
  const [signal] = kinds(detectHealth(statsOf(turns), contextFor(turns)), "error_loop");
  assert.ok(signal);
  assert.equal(signal.metrics.errors, 6);
  assert.equal(signal.metrics.loopTurns, 3);
  assert.equal(signal.metrics.retries, 3);
  assert.equal(signal.severity, round4(wilsonLow(6, 16)));
  assert.equal(signal.impact, 9);

  const fewer = signalTurns([...times(2, loop), ...times(40, ok)]);
  assert.equal(
    kinds(detectHealth(statsOf(fewer), contextFor(fewer)), "error_loop").length,
    0,
    "4 errors < 5",
  );
});

test("failures only in imported history open no error_loop; the same failures live do", () => {
  const loop = () =>
    fresh().search(["link"]).invoke("link").error("link").invoke("link").error("link");
  const ok = () => fresh().search(["link"]).invoke("link");
  const live = signalTurns([...times(3, loop), ...times(10, ok)]);
  assert.equal(kinds(detectHealth(statsOf(live), contextFor(live)), "error_loop").length, 1);
  const history = signalTurns(times(3, loop)).map((t) => ({ ...t, imported: true as const }));
  const mixed = [...history, ...signalTurns(times(10, ok))];
  assert.equal(kinds(detectHealth(statsOf(mixed), contextFor(mixed)), "error_loop").length, 0);
});

test("latency_outlier compares a tool's p95 with the project median and the absolute floor", () => {
  const slow = (i: number) =>
    fresh()
      .search(["lookup"])
      .invoke("lookup")
      .end("lookup", { tookMs: 14_000 + i });
  const fast = () => fresh().search(["quick"]).invoke("quick").end("quick", { tookMs: 200 });
  const turns = signalTurns([...times(20, slow), ...times(100, fast)]);
  const [signal] = kinds(detectHealth(statsOf(turns), contextFor(turns)), "latency_outlier");
  assert.ok(signal);
  assert.equal(signal.subjectKey, "lookup");
  assert.equal(signal.metrics.medianMs, 200);
  assert.equal(signal.severity, round4(wilsonLow(20, 20)));
  assert.ok(signal.evidence.turnIds.length > 0);

  const quick = signalTurns([
    ...times(20, () =>
      fresh().search(["lookup"]).invoke("lookup").end("lookup", { tookMs: 9_000 }),
    ),
    ...times(100, fast),
  ]);
  assert.equal(
    kinds(detectHealth(statsOf(quick), contextFor(quick)), "latency_outlier").length,
    0,
    "under the 10 s floor",
  );
});

test("latency_outlier states the tool's own typical call and the time really spent in it", () => {
  // 18 calls of 5 s and 2 of 30 s: typical is 5 s, not the project's 200 ms,
  // and the waiting is the 150 s really spent, not 20 calls at the p95.
  const call = (i: number) =>
    fresh()
      .search(["match"])
      .invoke("match")
      .end("match", { tookMs: i < 18 ? 5_000 : 30_000 });
  const fast = () => fresh().search(["quick"]).invoke("quick").end("quick", { tookMs: 200 });
  const turns = signalTurns([...times(20, call), ...times(100, fast)]);
  const [signal] = kinds(detectHealth(statsOf(turns), contextFor(turns)), "latency_outlier");
  assert.ok(signal);
  assert.equal(signal.metrics.toolMedianMs, 5_000);
  assert.equal(signal.metrics.medianMs, 200, "the project median stays for the bar");
  assert.equal(signal.impact, 150, "18 x 5 s + 2 x 30 s");
});

test("latency_outlier leaves out tools built to wait", () => {
  const fast = () => fresh().search(["quick"]).invoke("quick").end("quick", { tookMs: 200 });
  // A long-poll by name: slow is its job.
  const poll = (i: number) =>
    fresh()
      .search(["wait_for_chat"])
      .invoke("wait_for_chat")
      .end("wait_for_chat", { tookMs: 15_000 + (i % 5) * 9_000 });
  const named = signalTurns([...times(30, poll), ...times(100, fast)]);
  assert.equal(
    kinds(detectHealth(statsOf(named), contextFor(named)), "latency_outlier").length,
    0,
    "a wait tool",
  );
  // A timeout cap: many calls end at the same ceiling.
  const capped = (i: number) =>
    fresh()
      .search(["listen"])
      .invoke("listen")
      .end("listen", { tookMs: i % 3 === 0 ? 60_000 : 4_000 + i });
  const ceiling = signalTurns([...times(30, capped), ...times(100, fast)]);
  assert.equal(
    kinds(detectHealth(statsOf(ceiling), contextFor(ceiling)), "latency_outlier").length,
    0,
    "calls pile up at a cap",
  );
});

test("latency_outlier leaves out waits for a person in any language, and approval tools", () => {
  const fast = () => fresh().search(["quick"]).invoke("quick").end("quick", { tookMs: 200 });
  for (const tool of [
    "attendi_utente",
    "AskUserQuestion",
    "ask_user",
    "request_approval",
    "confirm_with_human",
    "esperaRespuesta",
  ]) {
    // 20-minute calls with some spread: a person deciding, not a slow tool.
    const waits = (i: number) =>
      fresh()
        .invoke(tool)
        .end(tool, { tookMs: 1_200_000 + (i % 7) * 60_000 });
    const turns = signalTurns([...times(30, waits), ...times(100, fast)]);
    assert.equal(
      kinds(detectHealth(statsOf(turns), contextFor(turns)), "latency_outlier").length,
      0,
      tool,
    );
  }
});

test("latency_outlier leaves out sub-agent calls", () => {
  const fast = () => fresh().search(["quick"]).invoke("quick").end("quick", { tookMs: 200 });
  for (const tool of ["Agent", "Task", "invoke_subagent"]) {
    const delegated = (i: number) =>
      fresh()
        .invoke(tool)
        .end(tool, { tookMs: 180_000 + (i % 5) * 7_000 });
    const turns = signalTurns([...times(30, delegated), ...times(100, fast)]);
    assert.equal(
      kinds(detectHealth(statsOf(turns), contextFor(turns)), "latency_outlier").length,
      0,
      tool,
    );
  }
});

test("latency_outlier leaves out a tool shaped like a wait: a long typical call and a far longer tail", () => {
  const fast = () => fresh().search(["quick"]).invoke("quick").end("quick", { tookMs: 200 });
  // Typical call 40 s, tail at 20 minutes: someone answering, whatever the tool is called.
  const proposes = (i: number) =>
    fresh()
      .invoke("propose_plan")
      .end("propose_plan", { tookMs: i % 4 === 0 ? 1_200_000 + i * 20_000 : 40_000 + i * 10 });
  const turns = signalTurns([...times(40, proposes), ...times(100, fast)]);
  assert.equal(kinds(detectHealth(statsOf(turns), contextFor(turns)), "latency_outlier").length, 0);
});

test("latency_outlier still fires on a normal tool with a p95 of 12 s against a 200 ms project median", () => {
  const fast = () => fresh().search(["quick"]).invoke("quick").end("quick", { tookMs: 200 });
  const lookup = (i: number) =>
    fresh()
      .invoke("lookup_customer")
      .end("lookup_customer", { tookMs: i % 5 === 0 ? 12_000 + i * 400 : 800 + i });
  const turns = signalTurns([...times(40, lookup), ...times(100, fast)]);
  const [signal] = kinds(detectHealth(statsOf(turns), contextFor(turns)), "latency_outlier");
  assert.equal(signal?.subjectKey, "lookup_customer");
});

test("dead_tool needs an old, busy ledger and agreement from the usage counters", () => {
  const turns = signalTurns(times(200, () => fresh().search(["used"]).invoke("used")));
  const catalog: CatalogEntryFact[] = ["used", "dead_a", "dead_b"].map((id) => ({
    kind: "tool",
    entryId: id,
    name: id,
    searchable: id,
  }));
  const base = contextFor(turns, { catalog });
  const old = { ...base, ledgerStartedAt: new Date(base.windowEnd.getTime() - 20 * DAY_MS) };
  const result = detectHealth(statsOf(turns), old);
  const [signal] = kinds(result, "dead_tool");
  assert.deepEqual(signal?.subjectIds, ["dead_a", "dead_b"]);
  assert.equal(signal?.subjectKey, "project");
  assert.equal(signal?.impact, 2);
  assert.ok(result.measured.has("dead_tool"));

  const counted = detectHealth(statsOf(turns), {
    ...old,
    usage: [{ toolId: "dead_a", calls: 3, lastUsedAt: old.windowEnd }],
  });
  assert.deepEqual(
    kinds(counted, "dead_tool")[0]?.subjectIds,
    ["dead_b"],
    "usage counters disagree for dead_a",
  );

  const young = detectHealth(statsOf(turns), {
    ...base,
    ledgerStartedAt: new Date(base.windowEnd.getTime() - 3 * DAY_MS),
  });
  assert.equal(young.measured.has("dead_tool"), false, "a young ledger cannot call a tool dead");
});

test("abandoned_search is not measurable without invocations and fires on a high abandon share", () => {
  const searchOnly = () => fresh().search(["a", "b"]);
  const ran = () => fresh().search(["a"]).invoke("a");
  const mixed = signalTurns([...times(20, searchOnly), ...times(20, ran)]);
  const result = detectHealth(statsOf(mixed), contextFor(mixed));
  const [signal] = kinds(result, "abandoned_search");
  assert.equal(signal?.n, 40);
  assert.equal(signal?.severity, round4(wilsonLow(20, 40)));

  const noInvocations = signalTurns(times(40, searchOnly));
  const none = detectHealth(statsOf(noInvocations), contextFor(noInvocations));
  assert.equal(none.measured.has("abandoned_search"), false);
  assert.equal(kinds(none, "abandoned_search").length, 0);

  const few = signalTurns([...times(10, searchOnly), ...times(19, ran)]);
  assert.equal(
    kinds(detectHealth(statsOf(few), contextFor(few)), "abandoned_search").length,
    0,
    "29 turns < 30",
  );
});
