import assert from "node:assert/strict";
import { test } from "node:test";
import { analyzeProblems } from "./analyze";
import { proportionZ, rankSumZ } from "./baselines";
import { problemAdvice, problemSummary } from "./copy";
import { welchT } from "./detect-window";
import { serverOf, siblingsOf } from "./diagnosis";
import { type SessionBuilder, TEST_T0, testSession } from "./testing";
import { resolveProblemThresholds } from "./thresholds";
import { assignWaitedTime } from "./timeline";
import type { Problem, ToolCall } from "./types";

/**
 * The window detectors and what they are shown on: each finding is a
 * difference against a control (the tool's own successes, the same tool in
 * the other harnesses, the days before), never a level.
 */

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
// The detectors are read here on small sets: the floor an issue needs for a row of its own is tested apart, below.
const T = { ...resolveProblemThresholds({}), importantMinCalls: 5 };
const rowsOf = (...sessions: SessionBuilder[]) => sessions.flatMap((session) => session.rows);
const gated = (sessions: SessionBuilder[], owned?: ReadonlySet<string> | null) =>
  analyzeProblems(rowsOf(...sessions), {
    thresholds: T,
    windowMs: 30 * DAY,
    requireEvidence: true,
    ...(owned === undefined ? {} : { ownedTools: owned }),
  });
const find = (problems: readonly Problem[], id: string) =>
  problems.find((problem) => problem.id === id);
const oneSentence = (text: string) => text.endsWith(".") && !/undefined|NaN|null/.test(text);

test("waited time shares a stretch among the calls running in it, so a session's calls add up to the time some call ran", () => {
  const call = (eventId: string, at: number, tookMs: number | null): ToolCall => ({
    eventId,
    toolId: eventId,
    at,
    outcome: "ok",
    tookMs,
    error: null,
    argsBytes: null,
    argsKey: null,
    argsExact: false,
    requestedToolId: null,
    segment: null,
    waitedMs: null,
  });
  // a runs 0-10 s alone for 4 s, beside b for 6 s; c follows at once; d says no time.
  const calls = [
    call("a", 0, 10_000),
    call("b", 4_000, 6_000),
    call("c", 10_000, 2_000),
    call("d", 11_000, null),
  ];
  assignWaitedTime(calls);
  assert.deepEqual(
    calls.map((one) => one.waitedMs),
    [7_000, 3_000, 2_000, null],
  );
  assert.equal(7_000 + 3_000 + 2_000, 12_000, "the stretch from 0 to 12 s, counted once");
});

test("the tests behind the detectors read differences, and nothing from empty or flat samples", () => {
  assert.ok(proportionZ(30, 100, 2, 100) > 4);
  assert.equal(proportionZ(0, 0, 1, 10), 0);
  assert.ok(rankSumZ([5, 6, 7, 8, 9], [1, 2, 3, 4, 5]) > 2);
  assert.equal(rankSumZ([], [1]), 0);
  assert.equal(welchT([0.3, 0.3], [0, 0]), Number.POSITIVE_INFINITY);
  assert.equal(welchT([0.1], [0, 0]), 0, "one session is no sample");
});

/** Sessions where `update` fails, the agent runs `fetch` (and `edit` when given), and `update` then works; around it, `update` works and `list` follows. */
function detourSessions(followOkWith: string) {
  return Array.from({ length: 6 }, (_, i) => {
    const session = testSession(`d-${i}`, TEST_T0 + i * HOUR);
    for (let k = 0; k < 6; k += 1) session.call("update").call(followOkWith);
    return session
      .call("update", { error: "Brief is required" })
      .call("fetch")
      .call("update")
      .call("list");
  });
}

test("a detour after a failure is an issue when it follows the failures, and not when it follows the successes too", () => {
  const { problems } = gated(detourSessions("list"));
  const detour = find(problems, "recovery_path:update|fetch")!;
  assert.ok(detour, problems.map((problem) => problem.id).join(", "));
  assert.deepEqual(
    [detour.sessions, detour.metrics.detourCalls, detour.metrics.toolOkCalls],
    [6, 6, 42],
  );
  assert.equal(detour.metrics.afterFailureShare, 1);
  assert.equal(detour.metrics.afterSuccessShare, 0);
  // Six parts, each said.
  const evidence = detour.evidence!;
  for (const part of [
    evidence.scope,
    evidence.effect,
    evidence.cause,
    evidence.control,
    evidence.change.text,
  ])
    assert.ok(oneSentence(part), part);
  assert.deepEqual(evidence.target, {
    measure: "Share of update's failures recovered through fetch",
    now: 1,
    goal: 0,
    unit: "share",
  });
  assert.equal(evidence.change.owner, "tool");
  assert.ok(oneSentence(problemSummary(detour)) && oneSentence(problemAdvice(detour)));
  // The detour is waste: its calls, counted once.
  const cause = gated(detourSessions("list")).waste.causes.find(
    (one) => one.problemId === detour.id,
  )!;
  assert.equal(cause.wastedCalls, 6);

  // The same tools follow its successes as often: the agent's way of working, not the failure's cost.
  const usual = gated(detourSessions("fetch"));
  assert.equal(find(usual.problems, "recovery_path:update|fetch"), undefined);
  assert.ok(usual.withheld!.some((entry) => entry.reason === "no_control"));
});

test("a change to a tool the project's catalog does not hold is not the project's to make", () => {
  const sessions = detourSessions("list");
  assert.equal(
    find(gated(sessions, new Set(["update", "fetch"])).problems, "recovery_path:update|fetch")
      ?.evidence?.change.owned,
    true,
  );
  const notOwned = gated(sessions, new Set(["some_other_tool"]));
  assert.equal(find(notOwned.problems, "recovery_path:update|fetch"), undefined);
  assert.ok(notOwned.withheld!.some((entry) => entry.reason === "not_owned"));
  // No catalog: shown, ownership unknown, and the catalog asked for (once the window holds enough calls to ask).
  const unknown = gated([...sessions, testSession("more", TEST_T0 + DAY).calls(10, "list")], null);
  assert.equal(find(unknown.problems, "recovery_path:update|fetch")?.evidence?.change.owned, null);
  assert.ok(unknown.gaps!.some((gap) => gap.key === "tool_catalog"));
});

test("a tool failing far more in one harness than in the others is an issue of that harness, with the others as its target", () => {
  const codex = Array.from({ length: 6 }, (_, i) => {
    const session = testSession(`codex-${i}`, TEST_T0 + i * HOUR, "codex");
    for (let k = 0; k < 10; k += 1)
      session.call("run", k < 2 + (i % 2) ? { error: "sandbox denied" } : {});
    return session;
  });
  const claude = Array.from({ length: 6 }, (_, i) => {
    const session = testSession(`claude-${i}`, TEST_T0 + i * HOUR + 30 * MIN, "claude");
    for (let k = 0; k < 10; k += 1)
      session.call("run", k === 0 && i === 0 ? { error: "sandbox denied" } : {});
    return session;
  });
  const { problems } = gated([...codex, ...claude]);
  const outlier = find(problems, "segment_outlier:run|codex")!;
  assert.ok(outlier, problems.map((problem) => problem.id).join(", "));
  assert.deepEqual(
    [
      outlier.metrics.segment,
      outlier.metrics.otherSegments,
      outlier.metrics.segmentFailures,
      outlier.metrics.otherFailures,
    ],
    ["codex", "claude", 15, 1],
  );
  assert.equal(find(problems, "segment_outlier:run|claude"), undefined);
  assert.deepEqual(outlier.evidence!.target, {
    measure: "Share of run's calls failing in codex",
    now: 0.25,
    goal: 0.0167,
    unit: "share",
    spec: { read: "segment_failure_share", toolId: "run", segment: "codex" },
  });
  assert.equal(outlier.evidence!.change.owner, "agent_setup");
  assert.equal(
    problemSummary(outlier),
    "run fails 25% of 60 calls in codex, against 2% in claude.",
  );
});

/** One session a day, `calls` calls of `tool`, the first `failing` of them failing, each taking `ms`. */
function day(index: number, tool: string, failing: number, ms = 200, calls = 20) {
  const session = testSession(`day-${index}`, TEST_T0 + index * DAY + 9 * HOUR);
  for (let k = 0; k < calls; k += 1)
    session.call(tool, {
      ms,
      gapMs: MIN,
      ...(k < failing ? { error: "Upstream rejected the request" } : {}),
    });
  return session;
}

test("a tool that fails more from one day on, every day since, is a change point, with the days before as its target", () => {
  const sessions = Array.from({ length: 13 }, (_, i) =>
    day(i, "sync", i < 8 ? (i % 3 === 0 ? 1 : 0) : 8),
  );
  const { problems } = gated(sessions);
  const change = find(problems, "change_point:sync|failures")!;
  assert.ok(change, problems.map((problem) => problem.id).join(", "));
  assert.equal(change.metrics.since, TEST_T0 + 8 * DAY);
  assert.deepEqual(
    [
      change.metrics.before,
      change.metrics.after,
      change.metrics.daysBefore,
      change.metrics.daysAfter,
    ],
    [0.0188, 0.4, 8, 5],
  );
  assert.deepEqual(change.evidence!.target, {
    measure: "Share of sync's calls failing",
    now: 0.4,
    goal: 0.0188,
    unit: "share",
    spec: { read: "failure_share", toolId: "sync" },
  });
  assert.match(
    problemSummary(change),
    /^Since Nov 9 sync fails 40% of 100 calls, against 2% before\.$/,
  );
});

test("a broad tool whose days swing is no change point: the days after it must rank above the days before, as days", () => {
  // Days of 300 ms and 1.5 s by turns, then two slow days: as slow as days already seen.
  const swinging = Array.from({ length: 12 }, (_, i) =>
    day(i, "shell", 0, i >= 10 ? 1_600 : i % 2 === 0 ? 300 : 1_500),
  );
  assert.equal(find(gated(swinging).problems, "change_point:shell|latency"), undefined);
  // The same tool, slower every day from day 8 on than on any day before: a change.
  const slower = Array.from({ length: 13 }, (_, i) =>
    day(i, "shell", 0, i >= 8 ? 6_000 : 300 + (i % 3) * 100),
  );
  const change = find(gated(slower).problems, "change_point:shell|latency")!;
  assert.ok(change);
  assert.equal(change.evidence!.target.unit, "ms");
  assert.equal(change.evidence!.target.goal, 400);
  assert.equal(change.evidence!.change.owner, "service");
});

test("without the evidence check the window detectors do not run: the reading is as before", () => {
  const plain = analyzeProblems(rowsOf(...detourSessions("list")), {
    thresholds: T,
    windowMs: 30 * DAY,
  });
  assert.equal(
    plain.problems.some((problem) => problem.kind === "recovery_path"),
    false,
  );
  assert.equal(
    plain.problems.some((problem) => problem.evidence !== undefined),
    false,
  );
});

test("what the traces say about a cause: the server a tool comes from, failures turned down before any work, the arguments of the call that worked", () => {
  assert.equal(serverOf("mcp__acme_board__task_update"), "acme_board");
  assert.equal(serverOf("mcp__codex_apps__github.fetch"), "codex_apps");
  assert.equal(serverOf("Bash"), null);
  assert.deepEqual(
    siblingsOf("mcp__board__update", ["ToolSearch", "mcp__board__edit_brief", "mcp__other__x"]),
    ["mcp__board__edit_brief"],
  );
  assert.deepEqual(siblingsOf("update", ["fetch"]), []);

  // The same arguments worked after the detour (one-row calls with a hash): the call needed a step first.
  const same = Array.from({ length: 6 }, (_, i) => {
    const session = testSession(`h-${i}`, TEST_T0 + i * HOUR);
    for (let k = 0; k < 6; k += 1)
      session.call("mcp__board__update", { hash: `ok-${k}` }).call("list", { hash: `l-${k}` });
    return session
      .call("mcp__board__update", { hash: "same", ms: 2, error: "tool_error" })
      .call("mcp__board__edit_brief", { hash: "b" })
      .call("mcp__board__update", { hash: "same" });
  });
  const detour = find(
    gated(same).problems,
    "recovery_path:mcp__board__update|mcp__board__edit_brief",
  )!;
  assert.ok(detour);
  assert.deepEqual(
    [detour.metrics.sameArgsShare, detour.metrics.fastRejectShare, detour.metrics.siblings],
    [1, 1, "mcp__board__edit_brief"],
  );
});

test("a rise in failures says what came with it: turned down before any work, from one harness", () => {
  const sessions = Array.from({ length: 13 }, (_, i) => {
    const session = testSession(
      `r-${i}`,
      TEST_T0 + i * DAY + 9 * HOUR,
      i >= 8 ? "codex" : "claude",
    );
    for (let k = 0; k < 20; k += 1)
      session.call("sync", {
        ms: i >= 8 && k < 8 ? 1 : 200,
        gapMs: MIN,
        ...(k < (i >= 8 ? 8 : i % 3 === 0 ? 1 : 0) ? { error: "validation_failed" } : {}),
      });
    return session;
  });
  const change = find(gated(sessions).problems, "change_point:sync|failures")!;
  assert.ok(change);
  assert.deepEqual(
    [
      change.metrics.fastRejectShare,
      change.metrics.driverSegment,
      change.metrics.driverShareOfFailures,
      change.metrics.driverShareBefore,
    ],
    [1, "codex", 1, 0],
  );
});

test("an issue with its cause in the traces still needs to be large enough for a row; below that it is counted as a smaller issue", () => {
  // Six detours: real, proven against the control, and under the ten an issue needs.
  const small = analyzeProblems(rowsOf(...detourSessions("list")), {
    thresholds: resolveProblemThresholds({}),
    windowMs: 30 * DAY,
    requireEvidence: true,
  });
  assert.equal(find(small.problems, "recovery_path:update|fetch"), undefined);
  // So is the error behind it: six failed calls.
  assert.deepEqual(small.minor, [
    { kind: "error_group", issues: 1, sessions: 6 },
    { kind: "recovery_path", issues: 1, sessions: 6 },
  ]);
  // Both are listed once the floor is met, and nothing is counted as smaller.
  assert.ok(find(gated(detourSessions("list")).problems, "recovery_path:update|fetch"));
  assert.deepEqual(gated(detourSessions("list")).minor, []);
  // A harness whose rate is over the others' but not by the gap a row needs.
  const near = [
    ...Array.from({ length: 8 }, (_, i) => {
      const session = testSession(`cx-${i}`, TEST_T0 + i * HOUR, "codex");
      for (let k = 0; k < 20; k += 1) session.call("run", k < 2 ? { error: "sandbox denied" } : {});
      return session;
    }),
    ...Array.from({ length: 8 }, (_, i) => {
      const session = testSession(`cl-${i}`, TEST_T0 + i * HOUR + 30 * MIN, "claude");
      for (let k = 0; k < 20; k += 1)
        session.call("run", k === 0 && i < 6 ? { error: "sandbox denied" } : {});
      return session;
    }),
  ];
  const close = gated(near);
  assert.equal(
    find(close.problems, "segment_outlier:run|codex"),
    undefined,
    "10% against 3.75%: a gap under ten points",
  );
});

test("with the evidence check the Pareto is on one unit: a harness issue takes its excess failures, and the shares add up", () => {
  const codex = Array.from({ length: 6 }, (_, i) => {
    const session = testSession(`codex-${i}`, TEST_T0 + i * HOUR, "codex");
    for (let k = 0; k < 10; k += 1) session.call("run", k < 3 ? { error: "sandbox denied" } : {});
    return session;
  });
  const claude = Array.from({ length: 6 }, (_, i) => {
    const session = testSession(`claude-${i}`, TEST_T0 + i * HOUR + 30 * MIN, "claude");
    for (let k = 0; k < 10; k += 1) session.call("run");
    return session;
  });
  const reading = gated([...codex, ...claude, ...detourSessions("list")]);
  const cause = (id: string) => reading.waste.causes.find((one) => one.problemId === id);
  // 18 failures in codex, none elsewhere: all 18 are the harness's, and the detour's 6 extra calls are its own.
  assert.equal(cause("segment_outlier:run|codex")?.wastedCalls, 18);
  assert.equal(cause("recovery_path:update|fetch")?.wastedCalls, 6);
  assert.equal(
    Math.round(reading.waste.causes.reduce((total, one) => total + one.share, 0) * 1000),
    1000,
  );
  assert.ok(cause("segment_outlier:run|codex")!.share > cause("recovery_path:update|fetch")!.share);
});
