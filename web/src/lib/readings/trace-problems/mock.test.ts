import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildProblemsDemo,
  PROBLEMS_DEMO_DAYS,
  problemsDemoRows,
} from "@/lib/console/seed/problems-demo";
import { analyzeProblems, detectInstances } from "./analyze";
import { resolveProblemThresholds } from "./thresholds";
import { buildTimelines } from "./timeline";
import { PROBLEM_KINDS as ALL_KINDS, type ProblemKind, WINDOW_PROBLEM_KINDS } from "./types";

/**
 * The detectors scored against the session issues demo's labels: every
 * planted issue is found in the session it was planted in, about its subject;
 * no session reports anything that was not planted in it; and a look-alike
 * never reports the kind it resembles.
 */

const DAY = 86_400_000;
const ANCHOR = Date.UTC(2026, 10, 9, 12);
/** The defaults, whatever the environment says. */
/** Every planted issue shown, however few its sessions: the score is about what is found. */
const T = { ...resolveProblemThresholds({}), minIssueSessions: 1 };
const demo = buildProblemsDemo({ anchorMs: ANCHOR });
const rows = problemsDemoRows(demo.events);
const analysis = analyzeProblems(rows, { thresholds: T, windowMs: PROBLEMS_DEMO_DAYS * DAY });
const instances = detectInstances(buildTimelines(rows), T);
const lineOf = new Map(analysis.sessions.map((session) => [session.sessionId, session]));
const sorted = <V extends string>(values: Iterable<V>) => [...new Set(values)].sort();
const problemOf = (kind: ProblemKind, toolId: string) =>
  analysis.problems.find((problem) => problem.kind === kind && problem.toolIds[0] === toolId)!;

/** Whether what was planted is what was found: the kind, in that session, about that subject. */
function isFound(sessionId: string, kind: ProblemKind, subject: string): boolean {
  if (kind === "error_group")
    return analysis.errors.some(
      (group) => group.toolId === subject && group.sessionIds.includes(sessionId),
    );
  if (kind === "error_burst")
    return analysis.errors.some(
      (group) =>
        group.toolId === subject &&
        group.incidents.some((incident) => incident.sessionIds.includes(sessionId)),
    );
  return instances.some(
    (instance) =>
      instance.kind === kind &&
      instance.sessionId === sessionId &&
      (instance.subjectKey === subject || instance.subjectKey.startsWith(`${subject}|`)),
  );
}

test("the demo is the same on every build, and moving the anchor moves every event with it", () => {
  const again = buildProblemsDemo({ anchorMs: ANCHOR });
  assert.deepEqual(again, demo);
  assert.equal(new Set(demo.events.map((event) => event.key)).size, demo.events.length);
  const later = buildProblemsDemo({ anchorMs: ANCHOR + 3 * DAY });
  assert.deepEqual(later.sessions, demo.sessions);
  assert.deepEqual(
    later.events.map((event) => event.at - 3 * DAY),
    demo.events.map((event) => event.at),
  );
  // Two weeks, all of it before the anchor.
  const times = demo.events.map((event) => event.at);
  assert.ok(Math.max(...times) < ANCHOR && Math.min(...times) >= ANCHOR - PROBLEMS_DEMO_DAYS * DAY);
  assert.equal(lineOf.size, demo.sessions.length);
});

test("every planted issue is found in its session, about its subject", () => {
  const missed = demo.sessions.flatMap((session) =>
    session.planted
      .filter((plant) => !isFound(session.sessionId, plant.kind, plant.subject))
      .map((plant) => `${plant.kind} about ${plant.subject} in ${session.sessionId}`),
  );
  assert.deepEqual(missed, []);
});

test("no session reports anything that was not planted in it", () => {
  const wrong = demo.sessions
    .map((session) => ({
      sessionId: session.sessionId,
      found: sorted(lineOf.get(session.sessionId)!.kinds),
      planted: sorted(session.planted.map((plant) => plant.kind)),
    }))
    .filter(({ found, planted }) => found.join() !== planted.join());
  assert.deepEqual(wrong, []);
  // The same from the occurrences themselves, so a session line cannot hide one.
  const plantedIn = new Map(
    demo.sessions.map((session) => [
      session.sessionId,
      new Set(session.planted.map((plant) => plant.kind)),
    ]),
  );
  assert.deepEqual(
    instances
      .filter((instance) => !plantedIn.get(instance.sessionId)!.has(instance.kind))
      .map((instance) => `${instance.kind} in ${instance.sessionId}`),
    [],
  );
});

test("clean sessions report nothing, and a look-alike never reports the kind it resembles", () => {
  const clean = demo.sessions.filter((session) => session.planted.length === 0);
  assert.ok(clean.length >= 100);
  assert.deepEqual(
    clean
      .filter(
        (session) =>
          lineOf.get(session.sessionId)!.problems !== 0 ||
          lineOf.get(session.sessionId)!.errors !== 0,
      )
      .map((session) => session.sessionId),
    [],
  );
  const lookAlikes = demo.sessions.filter((session) => session.lookAlikeOf !== null);
  assert.deepEqual(
    lookAlikes
      .filter((session) => lineOf.get(session.sessionId)!.kinds.includes(session.lookAlikeOf!))
      .map((session) => `${session.lookAlikeOf} in ${session.sessionId}`),
    [],
  );
});

test("each kind has planted cases and a look-alike", () => {
  // The window kinds are read against a control over many sessions, with the evidence check; the seed plants the per-session ones.
  const PROBLEM_KINDS = ALL_KINDS.filter((kind) => !WINDOW_PROBLEM_KINDS.includes(kind));
  const planted = new Set(
    demo.sessions.flatMap((session) => session.planted.map((plant) => plant.kind)),
  );
  const resembled = new Set(demo.sessions.map((session) => session.lookAlikeOf));
  assert.deepEqual(
    PROBLEM_KINDS.filter((kind) => !planted.has(kind)),
    [],
  );
  // An error is an error: its look-alike is every session whose calls all worked.
  assert.deepEqual(
    PROBLEM_KINDS.filter((kind) => kind !== "error_group" && !resembled.has(kind)),
    [],
  );
  assert.deepEqual(sorted(analysis.problems.map((problem) => problem.kind)), sorted(PROBLEM_KINDS));
  // Both lanes are there: calls paired from a start and an end, and one-row calls with an argument hash.
  assert.ok(
    rows.some((row) => row.type === "invoke_start") &&
      rows.some((row) => row.argHash !== null && row.type === "invoke_end"),
  );
});

test("the detectors can miss: without a planted case, or with a look-alike that fires, the score fails", () => {
  // Thresholds loose enough to fire on the look-alikes: three pages become a repeated call, two searches a run.
  const loose = analyzeProblems(rows, {
    thresholds: { ...T, repeatMinCalls: 3, searchRunMinSearches: 2 },
    windowMs: PROBLEMS_DEMO_DAYS * DAY,
  });
  const looseLine = new Map(loose.sessions.map((session) => [session.sessionId, session]));
  const fired = demo.sessions.filter(
    (session) =>
      session.lookAlikeOf !== null &&
      looseLine.get(session.sessionId)!.kinds.includes(session.lookAlikeOf),
  );
  assert.deepEqual(sorted(fired.map((session) => session.plan)), [
    "alike-paging",
    "alike-two-searches",
  ]);
  // Thresholds strict enough to miss what was planted.
  const strict = analyzeProblems(rows, {
    thresholds: { ...T, retryMinFailures: 4, largeArgsBytes: 1_000_000 },
    windowMs: PROBLEMS_DEMO_DAYS * DAY,
  });
  const strictLine = new Map(strict.sessions.map((session) => [session.sessionId, session]));
  const missed = demo.sessions.filter((session) =>
    session.planted.some((plant) => !strictLine.get(session.sessionId)!.kinds.includes(plant.kind)),
  );
  assert.deepEqual(sorted(missed.map((session) => session.plan)), [
    "large-article",
    "retry-recovered",
  ]);
});

test("errors add up to one group per tool and cause", () => {
  assert.deepEqual(
    analysis.errors.map((group) => [
      group.toolId,
      group.error.template,
      group.count,
      group.sessions,
      group.error.noDetail,
      group.error.errorClass,
    ]),
    [
      // 24 different order ids, one group.
      ["get_order", "Order <id> not found", 24, 24, false, "not_found"],
      ["issue_refund", "validation_failed", 20, 5, true, "validation"],
      [
        "get_order",
        "503 Service Unavailable: order-service did not answer",
        15,
        9,
        false,
        "server",
      ],
      [
        "update_ticket",
        'Field "<value>" is not valid: a closed ticket cannot be set to "<value>"',
        12,
        4,
        false,
        "validation",
      ],
      // Six sessions that stopped at it, four that went on.
      [
        "escalate_ticket",
        "The escalation queue is closed outside support hours",
        10,
        10,
        false,
        "other",
      ],
      [
        "update_ticket",
        'Field "<value>" must be one of low, normal, high',
        8,
        8,
        false,
        "validation",
      ],
      ["find_customer", "Several customers match", 1, 1, false, "other"],
    ],
  );
  assert.equal(analysis.totals.errors, 90);
  assert.equal(analysis.totals.noDetailErrors, 20);
  // The single error fixed on the next call is recovered every time; the bare code never is.
  assert.deepEqual(
    analysis.errors.map((group) => group.recovered),
    [0, 0, 3, 12, 0, 8, 1],
  );
});

test("only the outage is a burst: an error that happens all week is a group and nothing more", () => {
  const bursts = analysis.problems.filter((problem) => problem.kind === "error_burst");
  assert.deepEqual(
    bursts.map((burst) => [
      burst.toolIds[0],
      burst.occurrences,
      burst.calls,
      burst.sessions,
      burst.metrics.maxSessions,
      burst.severity,
      burst.error?.errorClass,
    ]),
    [["get_order", 2, 15, 9, 6, "high", "server"]],
  );
  const [second, first] = bursts[0]!.incidents!;
  assert.deepEqual(
    [first!.sessions, first!.errors, second!.sessions, second!.errors],
    [6, 12, 3, 3],
  );
  // Six sessions within four minutes, and again five days later.
  assert.ok(first!.endAt - first!.startAt <= 4 * 60_000);
  assert.ok(second!.startAt - first!.endAt > 4 * DAY);
  assert.deepEqual(
    first!.sessionIds.map((id) => id.slice(0, -3)),
    Array.from({ length: 6 }, () => "outage-first"),
  );
  const chronic = analysis.errors.find((group) => group.error.template === "Order <id> not found")!;
  assert.deepEqual(chronic.incidents, []);
});

test("a retry run the agent never got past is worse than one it did", () => {
  const stuck = problemOf("retry_while_failing", "issue_refund");
  assert.deepEqual(
    [
      stuck.severity,
      stuck.occurrences,
      stuck.sessions,
      stuck.metrics.failures,
      stuck.metrics.maxFailures,
      stuck.metrics.recovered,
      stuck.error?.noDetail,
    ],
    ["high", 5, 5, 20, 4, 0, true],
  );
  const recovered = problemOf("retry_while_failing", "update_ticket");
  assert.deepEqual(
    [
      recovered.severity,
      recovered.occurrences,
      recovered.metrics.failures,
      recovered.metrics.recovered,
      recovered.error?.noDetail,
    ],
    ["medium", 4, 12, 4, false],
  );
});

test("duplicates are counted only where the arguments are known to be the same", () => {
  const duplicates = problemOf("repeated_call", "get_order");
  assert.deepEqual(
    [
      duplicates.occurrences,
      duplicates.calls,
      duplicates.metrics.maxRun,
      duplicates.metrics.duplicates,
      duplicates.metrics.sameSize,
      duplicates.severity,
    ],
    [5, 30, 6, 25, 0, "medium"],
  );
  const sameTool = problemOf("repeated_call", "add_note");
  assert.deepEqual(
    [
      sameTool.occurrences,
      sameTool.calls,
      sameTool.metrics.maxRun,
      sameTool.metrics.duplicates,
      sameTool.severity,
    ],
    [6, 48, 8, 0, "low"],
  );
});

test("circles, slow calls, large arguments, search runs and guessed names carry their numbers", () => {
  const circle = problemOf("call_circle", "get_ticket");
  assert.deepEqual(
    [
      circle.toolIds,
      circle.occurrences,
      circle.calls,
      circle.metrics.repeats,
      circle.metrics.maxRepeats,
    ],
    [["get_ticket", "update_ticket"], 4, 32, 16, 4],
  );
  const slowExport = problemOf("slow_call", "export_report");
  assert.deepEqual(
    [
      slowExport.calls,
      slowExport.sessions,
      slowExport.metrics.overLimit,
      slowExport.metrics.overTypical,
    ],
    [5, 5, 5, 0],
  );
  assert.ok(
    Number(slowExport.metrics.maxMs) >= 45_000 && Number(slowExport.metrics.maxTypicalMs) < 22_000,
  );
  // One call far over its tool's usual 300 ms, and far under the 30 second limit.
  const slowSearch = problemOf("slow_call", "search_kb");
  assert.deepEqual(
    [
      slowSearch.calls,
      slowSearch.metrics.maxMs,
      slowSearch.metrics.overLimit,
      slowSearch.metrics.overTypical,
    ],
    [1, 9_200, 0, 1],
  );
  const large = problemOf("large_arguments", "update_article");
  assert.deepEqual(
    [large.calls, large.sessions, large.metrics.resent, large.metrics.maxBytes, large.argsBytes],
    [12, 4, 8, 252_600, 4 * (250_000 + 251_300 + 252_600)],
  );
  const searches = analysis.problems.find((problem) => problem.kind === "search_run")!;
  assert.deepEqual(
    [
      searches.occurrences,
      searches.calls,
      searches.metrics.maxSearches,
      searches.metrics.endedWithoutCall,
    ],
    [7, 30, 5, 2],
  );
  const guessed = problemOf("guessed_tool", "find_customer");
  assert.deepEqual(
    [
      guessed.subjectKey,
      guessed.calls,
      guessed.sessions,
      guessed.metrics.requested,
      guessed.metrics.failed,
    ],
    ["get_customer>find_customer", 7, 7, "get_customer", 1],
  );
});

test("cost is read where model calls were sent and left empty where they were not, so issues can be ordered by it", () => {
  const priced = analysis.sessions.filter((session) => session.costUsd !== null);
  // About two sessions in three.
  assert.ok(
    priced.length > 0.55 * analysis.sessions.length &&
      priced.length < 0.8 * analysis.sessions.length,
    String(priced.length),
  );
  assert.equal(analysis.totals.pricedSessions, priced.length);
  assert.deepEqual(
    sorted(priced.map((session) => session.sessionId)),
    demo.sessions
      .filter((session) => session.priced)
      .map((session) => session.sessionId)
      .sort(),
  );
  for (const session of analysis.sessions) {
    assert.equal(session.costUsd === null, session.modelCalls === 0, session.sessionId);
    if (session.costUsd !== null)
      assert.ok(session.costUsd > 0 && session.tokens > 0, session.sessionId);
  }
  assert.equal(
    analysis.totals.costUsd,
    Math.round(priced.reduce((total, session) => total + session.costUsd!, 0) * 1_000_000) /
      1_000_000,
  );
  // Enough issues carry a cost to be ordered by it, and they differ.
  const costs = analysis.problems
    .map((problem) => problem.costUsd)
    .filter((cost): cost is number => cost !== null && cost > 0);
  assert.ok(costs.length >= 10 && new Set(costs).size >= 8, String(costs.length));
  // 250 KB written by the model three times costs more than anything else.
  const byCost = [...analysis.problems].sort((a, b) => (b.costUsd ?? -1) - (a.costUsd ?? -1));
  assert.equal(byCost[0]!.kind, "large_arguments");
  // An issue never costs more than the sessions it was found in.
  for (const problem of analysis.problems)
    assert.ok((problem.costUsd ?? 0) <= analysis.totals.costUsd!, problem.id);
});

test("sessions carry what was found in them, and the totals are their sum", () => {
  assert.deepEqual(lineOf.get("clean-lookup-01")!.kinds, []);
  const stuck = lineOf.get("retry-stuck-01")!;
  assert.deepEqual(
    [stuck.kinds, stuck.problems, stuck.calls, stuck.errors],
    [["error_group", "retry_while_failing"], 2, 7, 4],
  );
  assert.deepEqual(lineOf.get("outage-first-01")!.kinds, ["error_group", "error_burst"]);
  assert.deepEqual(lineOf.get("alike-chronic-error-01")!.kinds, ["error_group"]);
  assert.equal(analysis.totals.sessions, demo.sessions.length);
  assert.equal(
    analysis.totals.sessionsWithProblems,
    demo.sessions.filter((session) => session.planted.length > 0).length,
  );
  assert.equal(
    analysis.totals.calls,
    analysis.sessions.reduce((total, session) => total + session.calls, 0),
  );
  assert.equal(analysis.totals.unfinishedCalls, 0);
});
