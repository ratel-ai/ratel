import assert from "node:assert/strict";
import { test } from "node:test";
import { costFor } from "@/lib/ingest/pricing";
import {
  detectCallCircles,
  detectGuessedTools,
  detectInSession,
  detectLargeArguments,
  detectRepeatedCalls,
  detectRetries,
  detectSearchRuns,
  detectSlowCalls,
  toolMedians,
} from "./detect-session";
import { fingerprintError } from "./fingerprint";
import { PRICED_MODEL, type SessionBuilder, testSession } from "./testing";
import { type ProblemThresholds, resolveProblemThresholds } from "./thresholds";
import { buildTimelines } from "./timeline";

const MIN = 60_000;
/** The defaults, whatever the environment says. */
const T: ProblemThresholds = resolveProblemThresholds({});
const timelineOf = (builder: SessionBuilder) => buildTimelines(builder.rows)[0]!;
const NO_MEDIANS = new Map<string, number>();

test("retrying while failing: three failures of one tool in a row, other tools between", () => {
  const s = testSession("a")
    .call("save", { error: "validation_failed", ms: 200 })
    .call("read")
    .call("save", { error: "validation_failed", ms: 300 })
    .call("save", { error: "validation_failed", ms: 400 })
    .call("save");
  const found = detectRetries(timelineOf(s), T);
  assert.equal(found.length, 1);
  const [run] = found;
  const error = fingerprintError("validation_failed");
  assert.deepEqual(
    {
      kind: run!.kind,
      subjectKey: run!.subjectKey,
      toolIds: run!.toolIds,
      sessionId: run!.sessionId,
      calls: run!.calls,
      toolMs: run!.toolMs,
      argsBytes: run!.argsBytes,
      metrics: run!.metrics,
      error: run!.error,
    },
    {
      kind: "retry_while_failing",
      subjectKey: `save|${error.key}`,
      toolIds: ["save"],
      sessionId: "a",
      calls: 3,
      toolMs: 900,
      argsBytes: 150,
      metrics: { failures: 3, maxFailures: 3, recovered: 1 },
      error,
    },
  );
  const { calls } = timelineOf(s);
  assert.deepEqual(
    [run!.startAt, run!.endAt, run!.eventId],
    [calls[0]!.at, calls[3]!.at, calls[3]!.eventId],
  );
});

test("retrying while failing: what ends a run, and whether a success followed", () => {
  const retries = (builder: SessionBuilder, t = T) => detectRetries(timelineOf(builder), t);
  // Two failures are not a run until the threshold says so.
  const two = testSession("a").calls(2, "save", { error: "x" });
  assert.equal(retries(two).length, 0);
  assert.equal(retries(two, { ...T, retryMinFailures: 2 }).length, 1);
  // A success of the tool between them ends the run.
  assert.equal(
    retries(
      testSession("b").call("save", { error: "x" }).call("save").calls(2, "save", { error: "x" }),
    ).length,
    0,
  );
  // Eleven minutes apart is not one run.
  const apart = testSession("c")
    .call("save", { error: "x" })
    .call("save", { error: "x", gapMs: 11 * MIN })
    .call("save", { error: "x" });
  assert.equal(retries(apart).length, 0);
  assert.equal(retries(apart, { ...T, retryGapMs: 12 * MIN }).length, 1);
  // A call that never finished neither ends the run nor counts.
  const hung = testSession("d")
    .call("save", { error: "x" })
    .call("save", { unfinished: true })
    .calls(2, "save", { error: "x" });
  assert.deepEqual(
    retries(hung).map((run) => [run.calls, run.metrics.recovered]),
    [[3, 0]],
  );
  // The session ending, or the tool failing again later, is not a success.
  assert.equal(retries(testSession("e").calls(4, "save", { error: "x" }))[0]!.metrics.recovered, 0);
  const later = testSession("f")
    .calls(3, "save", { error: "x" })
    .call("save", { error: "x", gapMs: 11 * MIN });
  assert.deepEqual(
    retries(later).map((run) => [run.calls, run.metrics.recovered]),
    [[3, 0]],
  );
  // Another tool succeeding is not this tool succeeding.
  assert.equal(
    retries(testSession("g").calls(3, "save", { error: "x" }).call("read"))[0]!.metrics.recovered,
    0,
  );
  // Two tools failing in turn are two runs.
  const both = testSession("h");
  for (let i = 0; i < 3; i += 1) both.call("save", { error: "x" }).call("send", { error: "y" });
  assert.deepEqual(
    retries(both)
      .map((run) => run.toolIds[0])
      .sort(),
    ["save", "send"],
  );
  // The subject is the tool and the first failure's cause.
  const [first, second] = [
    retries(testSession("i").calls(3, "save", { error: "Task 12 not found" }))[0]!,
    retries(testSession("j").calls(3, "save", { error: "Task 99 not found" }))[0]!,
  ];
  assert.equal(first.subjectKey, second.subjectKey);
  assert.notEqual(
    first.subjectKey,
    retries(testSession("k").calls(3, "save", { error: "validation_failed" }))[0]!.subjectKey,
  );
});

test("repeated call: one tool four times in a row, close together, none failing", () => {
  const repeats = (builder: SessionBuilder, t = T) => detectRepeatedCalls(timelineOf(builder), t);
  const [run] = repeats(
    testSession("a").call("read").calls(5, "list", { bytes: 60, ms: 200 }).call("read"),
  );
  assert.deepEqual(
    {
      kind: run!.kind,
      subjectKey: run!.subjectKey,
      toolIds: run!.toolIds,
      calls: run!.calls,
      toolMs: run!.toolMs,
      argsBytes: run!.argsBytes,
      metrics: run!.metrics,
    },
    // The same size is a hint, never a duplicate.
    {
      kind: "repeated_call",
      subjectKey: "list",
      toolIds: ["list"],
      calls: 5,
      toolMs: 1_000,
      argsBytes: 300,
      metrics: { maxRun: 5, duplicates: 0, sameSize: 4, parallel: 0 },
    },
  );
  // Three pages of a list are not a run until the threshold says so.
  const three = testSession("b").calls(3, "list");
  assert.equal(repeats(three).length, 0);
  assert.equal(repeats(three, { ...T, repeatMinCalls: 3 }).length, 1);
  // Another tool between ends the run.
  assert.equal(repeats(testSession("c").calls(2, "list").call("read").calls(2, "list")).length, 0);
  // So does a pause.
  const paused = testSession("d")
    .calls(2, "list")
    .call("list", { gapMs: 2 * MIN })
    .call("list");
  assert.equal(repeats(paused).length, 0);
  assert.equal(repeats(paused, { ...T, repeatGapMs: 3 * MIN }).length, 1);
  assert.equal(repeats(testSession("e").calls(5, "list", { gapMs: 5 * MIN })).length, 0);
  // A failure ends it, and is not part of it.
  assert.equal(
    repeats(testSession("f").calls(2, "list").call("list", { error: "x" }).calls(2, "list")).length,
    0,
  );
  assert.deepEqual(
    repeats(testSession("g").calls(4, "list").call("list", { error: "x" })).map(
      (found) => found.calls,
    ),
    [4],
  );
  assert.deepEqual(
    repeats(testSession("h").call("list", { error: "x" }).calls(4, "list")).map(
      (found) => found.calls,
    ),
    [4],
  );
});

test("repeated call: an argument hash proves a duplicate, a size does not", () => {
  const hashed = testSession("a");
  for (const hash of ["k1", "k1", "k2", "k1", "k3"]) hashed.call("get", { hash });
  assert.deepEqual(detectRepeatedCalls(timelineOf(hashed), T)[0]!.metrics, {
    maxRun: 5,
    duplicates: 2,
    sameSize: 0,
    parallel: 0,
  });
  const sized = testSession("b");
  for (const bytes of [10, 20, 10, 30]) sized.call("get", { bytes });
  assert.deepEqual(detectRepeatedCalls(timelineOf(sized), T)[0]!.metrics, {
    maxRun: 4,
    duplicates: 0,
    sameSize: 1,
    parallel: 0,
  });
  const bare = testSession("c").calls(4, "get", { bytes: null });
  assert.deepEqual(detectRepeatedCalls(timelineOf(bare), T)[0]!.metrics, {
    maxRun: 4,
    duplicates: 0,
    sameSize: 0,
    parallel: 0,
  });
});

test("going in circles: the same two or three tools in the same order three times", () => {
  const circles = (builder: SessionBuilder, t = T) => detectCallCircles(timelineOf(builder), t);
  const turn = (builder: SessionBuilder, times: number, ...tools: string[]) => {
    for (let i = 0; i < times; i += 1) for (const tool of tools) builder.call(tool);
    return builder;
  };
  const [pair] = circles(turn(testSession("a").call("start"), 3, "b_tool", "a_tool").call("end"));
  // B then A is the same subject as A then B.
  assert.deepEqual(
    {
      kind: pair!.kind,
      subjectKey: pair!.subjectKey,
      toolIds: pair!.toolIds,
      calls: pair!.calls,
      toolMs: pair!.toolMs,
      metrics: pair!.metrics,
    },
    {
      kind: "call_circle",
      subjectKey: "a_tool>b_tool",
      toolIds: ["a_tool", "b_tool"],
      calls: 6,
      toolMs: 600,
      metrics: { repeats: 3, maxRepeats: 3, errors: 0 },
    },
  );
  assert.equal(
    circles(turn(testSession("b"), 4, "a_tool", "b_tool"))[0]!.subjectKey,
    "a_tool>b_tool",
  );
  // Three tools: any starting point is the same circle, the other order is another.
  assert.equal(circles(turn(testSession("c"), 3, "x", "y", "z"))[0]!.subjectKey, "x>y>z");
  assert.equal(circles(turn(testSession("d"), 3, "y", "z", "x"))[0]!.subjectKey, "x>y>z");
  assert.equal(circles(turn(testSession("e"), 3, "x", "z", "y"))[0]!.subjectKey, "x>z>y");
  // Twice is not a circle until the threshold says so.
  const twice = turn(testSession("f"), 2, "x", "y").call("z");
  assert.equal(circles(twice).length, 0);
  assert.equal(circles(twice, { ...T, cycleMinRepeats: 2 }).length, 1);
  // A sequence that never repeats in order is not one, nor is one tool with itself.
  assert.equal(
    circles(
      testSession("g")
        .call("a")
        .call("b")
        .call("c")
        .call("b")
        .call("a")
        .call("c")
        .call("a")
        .call("b"),
    ).length,
    0,
  );
  assert.equal(circles(testSession("h").calls(8, "a")).length, 0);
  assert.equal(circles(turn(testSession("i"), 3, "a", "a", "b")).length, 0);
  // Failures inside the circle are counted.
  const failing = testSession("j");
  for (let i = 0; i < 3; i += 1) failing.call("edit", { error: "x" }).call("check");
  assert.deepEqual(circles(failing)[0]!.metrics, { repeats: 3, maxRepeats: 3, errors: 3 });
  // Two circles in one session are two occurrences.
  assert.equal(
    circles(turn(turn(testSession("k"), 3, "a", "b").call("pause"), 3, "c", "d")).length,
    2,
  );
});

test("slow call: over the limit, or far over the tool's own usual duration", () => {
  // 20 calls of one second, one of twelve: twelve times its median and over the floor.
  const usual = testSession("a").calls(20, "export", { ms: 1_000 }).call("export", { ms: 12_000 });
  const medians = toolMedians([timelineOf(usual)], T);
  assert.deepEqual([...medians], [["export", 1_000]]);
  const [slow] = detectSlowCalls(timelineOf(usual), medians, T);
  assert.deepEqual(
    {
      kind: slow!.kind,
      subjectKey: slow!.subjectKey,
      calls: slow!.calls,
      toolMs: slow!.toolMs,
      metrics: slow!.metrics,
    },
    {
      kind: "slow_call",
      subjectKey: "export",
      calls: 1,
      toolMs: 12_000,
      metrics: { maxMs: 12_000, maxTypicalMs: 1_000, overLimit: 0, overTypical: 1 },
    },
  );
  // Under 20 calls the tool has no usual duration yet.
  const few = testSession("b").calls(18, "export", { ms: 1_000 }).call("export", { ms: 12_000 });
  assert.equal(toolMedians([timelineOf(few)], T).size, 0);
  assert.equal(detectSlowCalls(timelineOf(few), toolMedians([timelineOf(few)], T), T).length, 0);
  assert.equal(
    detectSlowCalls(
      timelineOf(few),
      toolMedians([timelineOf(few)], { ...T, slowMinToolCalls: 10 }),
      T,
    ).length,
    1,
  );
  // Over 30 seconds is slow whatever the tool; 30 seconds exactly is not.
  const long = testSession("c")
    .call("report", { ms: 30_000 })
    .call("report", { ms: 31_000 })
    .call("report", { ms: 45_000 })
    .call("other", { ms: 40_000 });
  const found = detectSlowCalls(timelineOf(long), NO_MEDIANS, T);
  assert.deepEqual(
    found.map((one) => [
      one.subjectKey,
      one.calls,
      one.toolMs,
      one.metrics.maxMs,
      one.metrics.overLimit,
    ]),
    [
      ["report", 2, 76_000, 45_000, 2],
      ["other", 1, 40_000, 40_000, 1],
    ],
  );
  assert.equal(found[0]!.eventId, timelineOf(long).calls[2]!.eventId);
  assert.equal(found[0]!.metrics.maxTypicalMs, null);
  assert.equal(
    detectSlowCalls(timelineOf(long), NO_MEDIANS, { ...T, slowCallMs: 60_000 }).length,
    0,
  );
  // A tool that is slow but usual is not flagged: 25 seconds against a median of 20.
  const steady = testSession("d")
    .calls(20, "render", { ms: 20_000 })
    .calls(3, "render", { ms: 25_000 });
  assert.equal(
    detectSlowCalls(timelineOf(steady), toolMedians([timelineOf(steady)], T), T).length,
    0,
  );
  // A fast tool's blip stays under the floor: 2 seconds against 100 ms.
  const blip = testSession("e").calls(20, "ping", { ms: 100 }).call("ping", { ms: 2_000 });
  assert.equal(detectSlowCalls(timelineOf(blip), toolMedians([timelineOf(blip)], T), T).length, 0);
  assert.equal(
    detectSlowCalls(timelineOf(blip), toolMedians([timelineOf(blip)], T), {
      ...T,
      slowRelativeFloorMs: 1_000,
    }).length,
    1,
  );
  assert.equal(
    detectSlowCalls(timelineOf(blip), toolMedians([timelineOf(blip)], T), {
      ...T,
      slowRelativeFloorMs: 1_000,
      slowMedianMultiple: 50,
    }).length,
    0,
  );
  // The median is taken over every session, and an unfinished call has no duration.
  const across = [
    timelineOf(testSession("f").calls(10, "sync", { ms: 400 })),
    timelineOf(testSession("g").calls(10, "sync", { ms: 600 }).call("sync", { unfinished: true })),
  ];
  assert.deepEqual([...toolMedians(across, T)], [["sync", 400]]);
});

test("large arguments: over 100 KB, per tool, counting what is sent again", () => {
  const s = testSession("a")
    .call("update_document", { bytes: 250_000 })
    .call("read")
    .call("update_document", { bytes: 251_000 })
    .call("update_document", { bytes: 60_000 })
    .call("update_document", { bytes: 252_000 })
    .call("attach", { bytes: 100_001 })
    .call("attach", { bytes: 100_000 });
  const found = detectLargeArguments(timelineOf(s), T);
  assert.deepEqual(
    found.map((one) => ({
      kind: one.kind,
      subjectKey: one.subjectKey,
      calls: one.calls,
      argsBytes: one.argsBytes,
      metrics: one.metrics,
    })),
    [
      {
        kind: "large_arguments",
        subjectKey: "update_document",
        calls: 3,
        argsBytes: 753_000,
        metrics: { maxBytes: 252_000, resent: 2 },
      },
      {
        kind: "large_arguments",
        subjectKey: "attach",
        calls: 1,
        argsBytes: 100_001,
        metrics: { maxBytes: 100_001, resent: 0 },
      },
    ],
  );
  assert.equal(found[0]!.eventId, timelineOf(s).calls[4]!.eventId);
  assert.equal(
    detectLargeArguments(
      timelineOf(testSession("b").calls(5, "update_document", { bytes: 60_000 })),
      T,
    ).length,
    0,
  );
  assert.equal(detectLargeArguments(timelineOf(s), { ...T, largeArgsBytes: 50_000 })[0]!.calls, 4);
  // The OTel lane sends no size: nothing to measure.
  assert.equal(
    detectLargeArguments(timelineOf(testSession("c").calls(3, "update_document", { hash: "h" })), T)
      .length,
    0,
  );
});

test("search run: three searches in a row with no call between", () => {
  const runs = (builder: SessionBuilder, t = T) => detectSearchRuns(timelineOf(builder), t);
  const acted = testSession("a").call("read").search().search().search().search().call("save");
  assert.deepEqual(
    runs(acted).map((run) => ({
      kind: run.kind,
      subjectKey: run.subjectKey,
      toolIds: run.toolIds,
      calls: run.calls,
      toolMs: run.toolMs,
      argsBytes: run.argsBytes,
      metrics: run.metrics,
    })),
    [
      {
        kind: "search_run",
        subjectKey: "search",
        toolIds: [],
        calls: 4,
        toolMs: 0,
        argsBytes: 0,
        metrics: { maxSearches: 4, endedWithoutCall: 0 },
      },
    ],
  );
  // A run the session ends on never led to a call.
  const gaveUp = testSession("b").call("read").search().search().search().search().search();
  assert.deepEqual(runs(gaveUp)[0]!.metrics, { maxSearches: 5, endedWithoutCall: 1 });
  // Two searches before a call are ordinary.
  const two = testSession("c").search().search().call("save");
  assert.equal(runs(two).length, 0);
  assert.equal(runs(two, { ...T, searchRunMinSearches: 2 }).length, 1);
  // A call between starts the count again.
  assert.equal(
    runs(testSession("d").search().search().call("read").search().search().call("save")).length,
    0,
  );
  assert.equal(
    runs(testSession("e").search().search().search().call("read").search().search().search())
      .length,
    2,
  );
});

test("guessed tool name: the agent asked for a name that is not the tool that ran", () => {
  const s = testSession("a")
    .call("update_task", { requested: "edit_task" })
    .call("update_task", { requested: "edit_task", error: "validation_failed" })
    .call("update_task", { requested: "update_task" })
    .call("update_task")
    .call("get_task", { requested: "fetch_task", ms: 300 });
  assert.deepEqual(
    detectGuessedTools(timelineOf(s)).map((one) => ({
      kind: one.kind,
      subjectKey: one.subjectKey,
      toolIds: one.toolIds,
      calls: one.calls,
      metrics: one.metrics,
    })),
    [
      {
        kind: "guessed_tool",
        subjectKey: "edit_task>update_task",
        toolIds: ["update_task"],
        calls: 2,
        metrics: { requested: "edit_task", failed: 1 },
      },
      {
        kind: "guessed_tool",
        subjectKey: "fetch_task>get_task",
        toolIds: ["get_task"],
        calls: 1,
        metrics: { requested: "fetch_task", failed: 0 },
      },
    ],
  );
  assert.equal(detectGuessedTools(timelineOf(testSession("b").calls(3, "update_task"))).length, 0);
});

test("cost is the priced model calls from the first call to the next call after the last", () => {
  const priced = testSession("a")
    .model(5_000, 50)
    .call("save", { error: "x" })
    .model(10_000, 100)
    .call("save", { error: "x" })
    .model(10_000, 100)
    .call("save", { error: "x" })
    .model(20_000, 200)
    .call("done")
    .model(40_000, 400);
  // The round trips that read each failure: not the one before the first call, not the one after the next call.
  const expected = [
    costFor(PRICED_MODEL, { input_tokens: 10_000, output_tokens: 100 })!,
    costFor(PRICED_MODEL, { input_tokens: 10_000, output_tokens: 100 })!,
    costFor(PRICED_MODEL, { input_tokens: 20_000, output_tokens: 200 })!,
  ];
  const [run] = detectRetries(timelineOf(priced), T);
  assert.ok(run!.costUsd !== null && run!.costUsd > 0);
  assert.equal(
    run!.costUsd,
    Math.round(expected.reduce((total, usd) => total + usd, 0) * 1_000_000) / 1_000_000,
  );
  // With no call after it, everything to the end of the session.
  const last = testSession("b")
    .calls(3, "save", { error: "x" })
    .model(10_000, 100)
    .model(10_000, 100);
  assert.equal(
    detectRetries(timelineOf(last), T)[0]!.costUsd,
    Math.round(2 * expected[0]! * 1_000_000) / 1_000_000,
  );
  // No model call, or none with a price: no cost, never an estimate.
  assert.equal(
    detectRetries(timelineOf(testSession("c").calls(3, "save", { error: "x" })), T)[0]!.costUsd,
    null,
  );
  const unknown = testSession("d")
    .model(10_000, 100, "house-model-1")
    .calls(3, "save", { error: "x" })
    .model(10_000, 100, "house-model-1");
  assert.equal(detectRetries(timelineOf(unknown), T)[0]!.costUsd, null);
  // A priced session whose occurrence saw no model call costs nothing, which is not the same as unknown.
  const quiet = testSession("e")
    .model(10_000, 100)
    .calls(3, "save", { error: "x" })
    .call("done")
    .model(10_000, 100);
  assert.equal(detectRetries(timelineOf(quiet), T)[0]!.costUsd, 0);
  // Searches are priced the same way.
  const searched = testSession("f")
    .search()
    .model(10_000, 100)
    .search()
    .model(10_000, 100)
    .search()
    .model(20_000, 200)
    .call("save")
    .model(40_000, 400);
  assert.equal(detectSearchRuns(timelineOf(searched), T)[0]!.costUsd, run!.costUsd);
});

test("a clean session reports nothing, and every detector runs through detectInSession", () => {
  const clean = testSession("a")
    .search()
    .search()
    .call("list")
    .call("list")
    .call("list")
    .call("read")
    .call("save", { bytes: 60_000 })
    .call("read", { ms: 4_000 })
    .call("save", { error: "Task not found" })
    .call("save");
  assert.deepEqual(detectInSession(timelineOf(clean), NO_MEDIANS, T), []);
  const busy = testSession("b")
    .search()
    .search()
    .search()
    .calls(3, "save", { error: "x" })
    .calls(4, "list")
    .call("render", { ms: 31_000 })
    .call("upload", { bytes: 200_000 })
    .call("get", { requested: "fetch" });
  for (let i = 0; i < 3; i += 1) busy.call("edit").call("check");
  assert.deepEqual(
    detectInSession(timelineOf(busy), NO_MEDIANS, T).map((one) => one.kind),
    [
      "retry_while_failing",
      "repeated_call",
      "call_circle",
      "slow_call",
      "large_arguments",
      "search_run",
      "guessed_tool",
    ],
  );
});

test("calls of one tool made in parallel are one step, not a repeat", () => {
  // Five calls that each start before the one before has finished: a fan-out.
  const fan = testSession("fan");
  fan.call("list", { ms: 1_000, gapMs: 10 });
  for (let i = 0; i < 4; i += 1) fan.call("list", { ms: 1_000, gapMs: -990 });
  assert.deepEqual(detectRepeatedCalls(buildTimelines(fan.rows)[0]!), []);

  // Two runs side by side and four one after another: only the four count.
  const mixed = testSession("mixed")
    .call("list", { ms: 1_000, gapMs: 10 })
    .call("list", { ms: 1_000, gapMs: -990 });
  for (let i = 0; i < 3; i += 1) mixed.call("list", { ms: 200, gapMs: 300 });
  const [found] = detectRepeatedCalls(buildTimelines(mixed.rows)[0]!);
  assert.equal(found?.calls, 4);
  assert.equal(found?.metrics.parallel, 1);
});

test("short calls made while a long call of the tool still runs are beside it, not a repeat", () => {
  // One long call, then four short ones, each after the last short one ended, all before the long one ends.
  const beside = testSession("beside").call("list", { ms: 5_000, gapMs: 10 });
  beside.call("list", { ms: 10, gapMs: -4_900 });
  for (let i = 0; i < 3; i += 1) beside.call("list", { ms: 10, gapMs: 10 });
  assert.deepEqual(detectRepeatedCalls(buildTimelines(beside.rows)[0]!), []);
});
