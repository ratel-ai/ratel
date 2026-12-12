import assert from "node:assert/strict";
import { test } from "node:test";
import { findIncidents, groupErrors } from "./errors";
import {
  DEFAULT_PROBLEM_THRESHOLDS,
  type ProblemThresholds,
  resolveProblemThresholds,
} from "./thresholds";
import type { ErrorIncident, SessionTimeline, ToolCall } from "./types";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** Pinned here so a tuned environment cannot change what these tests assert. */
const T: ProblemThresholds = {
  ...resolveProblemThresholds({}),
  recoveryLookahead: 5,
  burstMinSessions: 2,
  burstMinErrors: 3,
  burstWindowMs: 10 * MIN,
  burstRateMultiple: 4,
};

let seq = 0;
function call(toolId: string, at: number, error?: string | null, tookMs = 100): ToolCall {
  seq += 1;
  const failed = error !== undefined;
  return {
    eventId: `e${String(seq).padStart(4, "0")}`,
    toolId,
    at,
    outcome: failed ? "error" : "ok",
    tookMs,
    error: failed ? error : null,
    argsBytes: null,
    argsKey: null,
    argsExact: false,
    requestedToolId: null,
    segment: null,
    waitedMs: tookMs,
  };
}
function session(sessionId: string, calls: ToolCall[]): SessionTimeline {
  return {
    sessionId,
    calls,
    steps: calls.map((c) => ({ kind: "call" as const, call: c })),
    modelCalls: [],
  };
}
const hit = (sessionId: string, at: number) => ({
  sessionId,
  at,
  eventId: `${sessionId}@${at}`,
  tookMs: 100,
  costUsd: null,
});
/** A burst without its detail: when, how many errors, how many sessions. */
const brief = (incidents: readonly ErrorIncident[]) =>
  incidents.map(({ startAt, endAt, errors, sessions }) => ({ startAt, endAt, errors, sessions }));

test("errors group by tool and cause, and each group adds up", () => {
  const timelines = [
    session("s1", [
      call("update_task", 1 * MIN, "Task 3f2b8c1e-9a4d-4c7b-8e21-0d5f6a7b8c9d not found", 200),
      call("get_task", 2 * MIN),
      call("update_task", 3 * MIN, "Task 0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d not found", 300),
      call("update_task", 4 * MIN),
    ]),
    session("s2", [
      call("get_task", 10 * MIN),
      call("update_task", 11 * MIN, "Task 11111111-2222-4333-8444-555555555555 not found", 500),
    ]),
    session("s3", [
      call("add_comment", 20 * MIN, "Task 99999999-2222-4333-8444-555555555555 not found"),
      call("add_comment", 21 * MIN, "validation_failed"),
      call("add_comment", 22 * MIN, null),
    ]),
  ];
  const groups = groupErrors(timelines, DAY, T);
  assert.deepEqual(
    groups.map((group) => [group.toolId, group.error.template, group.count]),
    [
      ["update_task", "Task <id> not found", 3],
      ["add_comment", "No message", 1],
      ["add_comment", "validation_failed", 1],
      ["add_comment", "Task <id> not found", 1],
    ],
  );
  const [top] = groups;
  assert.equal(top!.id, `update_task|${top!.error.key}`);
  assert.equal(top!.sessions, 2);
  // Both errors of s1 are followed by a success of the same tool; the one of s2 ends its session.
  assert.equal(top!.recovered, 2);
  assert.equal(top!.endedSession, 1);
  assert.equal(top!.toolMs, 1_000);
  assert.equal(top!.costUsd, null);
  assert.deepEqual(top!.sessionIds, ["s1", "s2"]);
  assert.equal(top!.firstSeenAt, 1 * MIN);
  assert.equal(top!.lastSeenAt, 11 * MIN);
  assert.equal(top!.sample, "Task 11111111-2222-4333-8444-555555555555 not found");
  assert.equal(top!.error.errorClass, "not_found");
  assert.deepEqual(top!.examples, [
    { sessionId: "s2", eventId: timelines[1]!.calls[1]!.eventId, at: 11 * MIN, calls: 1 },
    { sessionId: "s1", eventId: timelines[0]!.calls[2]!.eventId, at: 3 * MIN, calls: 2 },
  ]);
  assert.deepEqual(
    groups.map((group) => group.error.noDetail),
    [false, true, true, false],
  );
  assert.equal(
    groupErrors(timelines, DAY, T).reduce((total, group) => total + group.count, 0),
    6,
  );
  assert.deepEqual(groupErrors([], DAY, T), []);
});

test("recovered means the same tool succeeds within the next calls of the session", () => {
  const far = [
    call("a", 1, "boom"),
    call("b", 2),
    call("b", 3),
    call("b", 4),
    call("b", 5),
    call("b", 6),
    call("a", 7),
  ];
  const otherTool = [call("a", 1, "boom"), call("b", 2)];
  const failsAgain = [call("a", 1, "boom"), call("a", 2, "boom")];
  const near = [call("a", 1, "boom"), call("b", 2), call("a", 3)];
  const recoveredOf = (calls: ToolCall[], t = T) =>
    groupErrors([session("s", calls)], DAY, t)[0]!.recovered;
  assert.equal(recoveredOf(far), 0);
  assert.equal(recoveredOf(far, { ...T, recoveryLookahead: 6 }), 1);
  assert.equal(recoveredOf(otherTool), 0);
  assert.equal(recoveredOf(failsAgain), 0);
  assert.equal(recoveredOf(near), 1);
});

test("after each failure the agent tried again and it worked, failed again, went on to other tools, or the session ended", () => {
  const groupOf = (calls: ToolCall[]) => groupErrors([session("s", calls)], DAY, T)[0]!;
  const after = (calls: ToolCall[]) => {
    const { recovered, failedAgain, movedOn, endedSession, count } = groupOf(calls);
    assert.equal(
      recovered + failedAgain + movedOn + endedSession,
      count,
      "every failure goes one way",
    );
    return { recovered, failedAgain, movedOn, endedSession };
  };
  assert.deepEqual(after([call("a", 1, "boom"), call("a", 2)]), {
    recovered: 1,
    failedAgain: 0,
    movedOn: 0,
    endedSession: 0,
  });
  // The first failure is tried again and fails; the second goes on to b.
  assert.deepEqual(after([call("a", 1, "boom"), call("a", 2, "boom"), call("b", 3)]), {
    recovered: 0,
    failedAgain: 1,
    movedOn: 1,
    endedSession: 0,
  });
  assert.deepEqual(after([call("a", 1, "boom")]), {
    recovered: 0,
    failedAgain: 0,
    movedOn: 0,
    endedSession: 1,
  });
  // A failure tried again later and then working counts as worked, not failed again.
  assert.deepEqual(after([call("a", 1, "boom"), call("a", 2, "boom"), call("a", 3)]), {
    recovered: 2,
    failedAgain: 0,
    movedOn: 0,
    endedSession: 0,
  });
});

test("a failure back within the fast-reject time was turned down before any work; one with no time is not counted", () => {
  const calls = [
    call("a", 1, "validation_failed", 1),
    call("a", 2, "validation_failed", T.fastRejectMs),
    call("a", 3, "validation_failed", T.fastRejectMs + 1),
    { ...call("a", 4, "validation_failed"), tookMs: null },
  ];
  assert.equal(groupErrors([session("s", calls)], DAY, T)[0]!.fastRejected, 2);
});

test("examples are the newest sessions, at most five", () => {
  const timelines = Array.from({ length: 8 }, (_, i) =>
    session(`s${i}`, [call("a", (i + 1) * HOUR, "Task not found")]),
  );
  const [group] = groupErrors(timelines, 30 * DAY, T);
  assert.deepEqual(
    group!.examples.map((example) => example.sessionId),
    ["s7", "s6", "s5", "s4", "s3"],
  );
  assert.equal(group!.sessions, 8);
});

test("a burst is one error in several sessions within minutes", () => {
  const hits = [hit("a", 0), hit("b", 1 * MIN), hit("c", 2 * MIN), hit("a", 3 * MIN)];
  assert.deepEqual(brief(findIncidents(hits, 7 * DAY, T)), [
    { startAt: 0, endAt: 3 * MIN, errors: 4, sessions: 3 },
  ]);
  // Hits chain while each is within the window of the one before.
  const chained = [hit("a", 0), hit("b", 9 * MIN), hit("c", 18 * MIN)];
  assert.deepEqual(brief(findIncidents(chained, 7 * DAY, T)), [
    { startAt: 0, endAt: 18 * MIN, errors: 3, sessions: 3 },
  ]);
});

test("a burst needs 2 sessions, 3 errors and the window", () => {
  // One session retrying is not a burst, however fast.
  assert.deepEqual(
    brief(
      findIncidents(
        [hit("a", 0), hit("a", 1_000), hit("a", 2_000), hit("a", 3_000), hit("a", 4_000)],
        7 * DAY,
        T,
      ),
    ),
    [],
  );
  // Two errors are not enough.
  assert.deepEqual(brief(findIncidents([hit("a", 0), hit("b", MIN)], 7 * DAY, T)), []);
  // Three errors in two sessions are.
  assert.equal(
    findIncidents([hit("a", 0), hit("b", MIN), hit("b", 2 * MIN)], 7 * DAY, T).length,
    1,
  );
  // Further apart than the window, they are three single errors.
  assert.deepEqual(
    brief(findIncidents([hit("a", 0), hit("b", 11 * MIN), hit("c", 22 * MIN)], 7 * DAY, T)),
    [],
  );
  assert.equal(
    findIncidents([hit("a", 0), hit("b", 10 * MIN), hit("c", 20 * MIN)], 7 * DAY, T).length,
    1,
  );
  // Each threshold is read from the argument.
  const three = [hit("a", 0), hit("b", MIN), hit("c", 2 * MIN)];
  assert.equal(findIncidents(three, 7 * DAY, T).length, 1);
  assert.equal(findIncidents(three, 7 * DAY, { ...T, burstMinErrors: 4 }).length, 0);
  assert.equal(findIncidents(three, 7 * DAY, { ...T, burstMinSessions: 4 }).length, 0);
  assert.equal(findIncidents(three, 7 * DAY, { ...T, burstWindowMs: 30_000 }).length, 0);
});

test("a steady all-day error is not a burst, a spike on top of it is", () => {
  // Every 8 minutes for a day, each in its own session: one long run at the error's own rate.
  const steady = Array.from({ length: 180 }, (_, i) => hit(`s${i}`, i * 8 * MIN));
  assert.deepEqual(brief(findIncidents(steady, DAY, T)), []);
  // Once an hour for a week: never two within the window.
  const hourly = Array.from({ length: 168 }, (_, i) => hit(`s${i}`, i * HOUR));
  assert.deepEqual(brief(findIncidents(hourly, 7 * DAY, T)), []);
  // The same hourly error, with 12 more in 6 sessions within 4 minutes on day 3.
  const spikeAt = 3 * DAY + 30 * MIN;
  const spike = Array.from({ length: 12 }, (_, i) => hit(`x${i % 6}`, spikeAt + i * 20_000));
  const mixed = [...hourly, ...spike].sort((a, b) => a.at - b.at);
  assert.deepEqual(brief(findIncidents(mixed, 7 * DAY, T)), [
    { startAt: spikeAt, endAt: spikeAt + 11 * 20_000, errors: 12, sessions: 6 },
  ]);
  // The rate multiple is what separates them: 4 errors in 11 minutes of a group that averages 1 in 11 minutes.
  const dense = Array.from({ length: 262 }, (_, i) => hit(`s${i}`, i * 11 * MIN));
  const blip = [...dense, hit("y1", 5 * HOUR + MIN), hit("y2", 5 * HOUR + 2 * MIN)].sort(
    (a, b) => a.at - b.at,
  );
  assert.deepEqual(brief(findIncidents(blip, 2 * DAY, { ...T, burstRateMultiple: 4 })), []);
  assert.deepEqual(brief(findIncidents(blip, 2 * DAY, { ...T, burstRateMultiple: 1 })), [
    { startAt: 297 * MIN, endAt: 308 * MIN, errors: 4, sessions: 4 },
  ]);
});

test("bursts are found per group, newest first, across sessions", () => {
  const outage = (start: number, sessions: number) =>
    Array.from({ length: sessions }, (_, i) =>
      session(`o${start}-${i}`, [
        call("update_task", start + i * 30_000, "Internal server error"),
        call("update_task", start + i * 30_000 + 5_000, "Internal server error"),
      ]),
    );
  const lone = Array.from({ length: 5 }, (_, i) =>
    session(`l${i}`, [call("update_task", (i + 1) * DAY, "Internal server error")]),
  );
  const retrying = session(
    "r",
    Array.from({ length: 6 }, (_, i) =>
      call("create_task", 2 * DAY + i * 1_000, "validation_failed"),
    ),
  );
  const groups = groupErrors(
    [...outage(10 * DAY, 4), ...outage(20 * DAY, 2), ...lone, retrying],
    30 * DAY,
    T,
  );
  const server = groups.find((group) => group.toolId === "update_task")!;
  assert.equal(server.count, 17);
  assert.deepEqual(brief(server.incidents), [
    { startAt: 20 * DAY, endAt: 20 * DAY + 35_000, errors: 4, sessions: 2 },
    { startAt: 10 * DAY, endAt: 10 * DAY + 95_000, errors: 8, sessions: 4 },
  ]);
  // A burst names its sessions, the tool time of its failures and its newest sessions.
  const [newest, oldest] = server.incidents;
  assert.deepEqual(newest!.sessionIds, [`o${20 * DAY}-0`, `o${20 * DAY}-1`]);
  assert.equal(oldest!.sessionIds.length, 4);
  assert.deepEqual([newest!.toolMs, oldest!.toolMs, newest!.costUsd], [400, 800, null]);
  assert.deepEqual(
    newest!.examples.map((example) => [example.sessionId, example.calls]),
    [
      [`o${20 * DAY}-1`, 2],
      [`o${20 * DAY}-0`, 2],
    ],
  );
  assert.deepEqual(groups.find((group) => group.toolId === "create_task")!.incidents, []);
});

test("every threshold is env-overridable and falls back when the value is not a positive number", () => {
  const defaults = resolveProblemThresholds({});
  assert.deepEqual(
    { ...defaults },
    {
      recoveryLookahead: 5,
      fastRejectMs: 5,
      burstMinSessions: 2,
      burstMinErrors: 3,
      burstWindowMs: 600_000,
      burstRateMultiple: 4,
      retryMinFailures: 3,
      retryGapMs: 600_000,
      repeatMinCalls: 4,
      repeatGapMs: 60_000,
      cycleMinRepeats: 3,
      slowCallMs: 30_000,
      slowMedianMultiple: 10,
      slowRelativeFloorMs: 5_000,
      slowMinToolCalls: 20,
      largeArgsBytes: 100_000,
      searchRunMinSearches: 3,
      sessionOverMs: 1_800_000,
      minIssueSessions: 5,
      recoveryMaxDetour: 6,
      recoveryMinLift: 3,
      segmentMinCalls: 30,
      segmentMinZ: 3,
      segmentMinRatio: 2,
      segmentMinGap: 0.05,
      changeMinCalls: 30,
      changeMinDaysAfter: 2,
      changeMinDaysBefore: 3,
      changeMinDayCalls: 10,
      changeMinDayZ: 2.5,
      changeMinZ: 4,
      changeMinRatio: 2,
      changeLatencyFloorMs: 1_000,
      importantReach: 0.1,
      importantMinCalls: 10,
      importantDetourShare: 0.2,
      importantGap: 0.1,
      importantSegmentRatio: 3,
      importantBurstSessions: 3,
    },
  );
  const upper = (name: string) => name.replace(/[A-Z]/g, (letter) => `_${letter}`).toUpperCase();
  for (const name of Object.keys(defaults) as (keyof ProblemThresholds)[]) {
    const env = { [`TRACE_PROBLEMS_${upper(name)}`]: "7" };
    assert.equal(resolveProblemThresholds(env)[name], 7, name);
    assert.equal(
      resolveProblemThresholds({ [`TRACE_PROBLEMS_${upper(name)}`]: "-1" })[name],
      defaults[name],
      name,
    );
    assert.equal(
      resolveProblemThresholds({ [`TRACE_PROBLEMS_${upper(name)}`]: "many" })[name],
      defaults[name],
      name,
    );
  }
  assert.equal(
    resolveProblemThresholds({ TRACE_PROBLEMS_BURST_RATE_MULTIPLE: "2.5" }).burstRateMultiple,
    2.5,
  );
  assert.equal(
    resolveProblemThresholds({ TRACE_PROBLEMS_BURST_MIN_ERRORS: "4.9" }).burstMinErrors,
    4,
  );
  assert.equal(typeof DEFAULT_PROBLEM_THRESHOLDS.burstWindowMs, "number");
});
