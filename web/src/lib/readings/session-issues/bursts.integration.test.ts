import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { seedTraceEvents } from "@/lib/platform/clickhouse/seed/test-support";
import type { BoundReadDb } from "@/lib/platform/db/statement-timeout";
import { fingerprintError } from "@/lib/readings/trace-problems/fingerprint";
import { resolveProblemThresholds } from "@/lib/readings/trace-problems/thresholds";
import { BURST_BASELINE_DAYS, RECENT_BURST_MS, type RecentBurst, readRecentBursts } from "./bursts";

/**
 * The day's bursts for Overview (RC-396), over the events in ClickHouse: an error in several
 * sessions within minutes is a burst, one older than a day is not read, one session retrying or a
 * tool that fails all week is none, and only the failed calls count.
 */

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const NOW_MS = Date.UTC(2026, 10, 9, 12);
const NOW = new Date(NOW_MS);
const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_PROJECT_ID = "33333333-3333-4333-8333-333333333333";
const QUIET_PROJECT_ID = "44444444-4444-4444-8444-444444444444";
/** Bursts in as few sessions as a burst needs (two): the fixtures are small; the threshold has its own case below. */
const T = { ...resolveProblemThresholds({}), minIssueSessions: 2 };
const DOWN = "503 Service Unavailable: upstream crm did not respond";
const PROMPT = "PROMPT-TEXT-THAT-MUST-STAY-IN-THE-DATABASE";
/** The reader takes a Postgres handle it no longer reads. */
const db = {} as BoundReadDb;

type Seeded = Parameters<typeof seedTraceEvents>[0][number];

async function seed(): Promise<void> {
  const rows: Seeded[] = [];
  const event = (
    projectId: string,
    type: string,
    sessionId: string | null,
    toolId: string | null,
    agoMs: number,
    error: string | null,
    payload: Record<string, unknown> = {},
  ) => {
    const at = new Date(NOW_MS - agoMs);
    rows.push({
      id: randomUUID(),
      projectId,
      type,
      sessionId,
      occurredAt: at,
      receivedAt: at,
      clientEventId: randomUUID(),
      toolId,
      tookMs: 250,
      errorMessage: error,
      payload,
    } as Seeded);
  };
  const failed = (
    sessionId: string,
    toolId: string,
    agoMs: number,
    error: string = DOWN,
    projectId = PROJECT_ID,
  ) => event(projectId, "invoke_error", sessionId, toolId, agoMs, error);

  // Three hours ago: crm_lookup's service is down for six minutes, in four sessions (one of them retried).
  for (const [sessionId, ago] of [
    ["s1", 0],
    ["s2", 1],
    ["s3", 2],
    ["s1", 3],
    ["s4", 6],
  ] as const)
    failed(sessionId, "crm_lookup", 3 * HOUR - ago * MIN);
  // The same tool rejecting arguments in three sessions an hour ago: another cause, a burst of its own. Through the gateway, the error in the payload.
  for (const [sessionId, ago] of [
    ["s5", 0],
    ["s6", 2],
    ["s7", 4],
  ] as const) {
    event(PROJECT_ID, "gateway_error", sessionId, "crm_lookup", HOUR - ago * MIN, null, {
      error: "validation_failed: account_id is required",
      messages: [{ role: "user", content: PROMPT }],
    });
  }
  // Two days ago: an outage of another tool, in three sessions. Too old for Overview.
  for (const [sessionId, ago] of [
    ["o1", 0],
    ["o2", 1],
    ["o3", 2],
  ] as const)
    failed(sessionId, "send_email", 2 * DAY - ago * MIN, "502 Bad Gateway");
  // One session retrying four times within a minute: several errors, one session.
  for (let i = 0; i < 4; i += 1)
    failed("lonely", "save_note", 5 * HOUR - i * 10_000, "429 Too Many Requests");
  // A tool that fails every twenty minutes all week, a different session each time: three within ten minutes is its usual rate.
  for (let i = 0; i < 7 * 24 * 3; i += 1)
    failed(`steady-${i}`, "flaky_search", i * 20 * MIN + 30_000, "index not ready");
  // Not failed calls, or not in a session, at the time of the outage: never read.
  for (const sessionId of ["s1", "s2", "s3"])
    event(PROJECT_ID, "invoke_end", sessionId, "crm_lookup", 3 * HOUR, null);
  for (let i = 0; i < 3; i += 1)
    event(PROJECT_ID, "invoke_error", null, "orphan_tool", 2 * HOUR - i * MIN, DOWN);
  event(PROJECT_ID, "otlp_model_call", "s1", null, 3 * HOUR, null, {
    error: DOWN,
    messages: [{ role: "user", content: PROMPT }],
  });
  // Another project's outage, now.
  for (const [sessionId, ago] of [
    ["x1", 0],
    ["x2", 1],
    ["x3", 2],
  ] as const)
    failed(sessionId, "ledger_export", 30 * MIN - ago * MIN, DOWN, OTHER_PROJECT_ID);
  await seedTraceEvents(rows);
}

const brief = (bursts: readonly RecentBurst[]) =>
  bursts.map((burst) => [
    burst.toolId,
    burst.error.errorClass,
    burst.sessions,
    burst.errors,
    burst.bursts,
  ]);

test("a burst in the last day is read with its tool, its cause, the sessions hit and the id the Errors list opens", async () => {
  const bursts = await readRecentBursts(db, { projectId: PROJECT_ID, now: NOW, thresholds: T });
  // The widest first; two causes of one tool are two bursts.
  assert.deepEqual(brief(bursts), [
    ["crm_lookup", "server", 4, 5, 1],
    ["crm_lookup", "validation", 3, 3, 1],
  ]);
  const [down, rejected] = bursts;
  assert.equal(down!.groupId, `crm_lookup|${fingerprintError(DOWN).key}`);
  assert.deepEqual([down!.startAt, down!.endAt], [NOW_MS - 3 * HOUR, NOW_MS - 3 * HOUR + 6 * MIN]);
  assert.equal(
    rejected!.groupId,
    `crm_lookup|${fingerprintError("validation_failed: account_id is required").key}`,
    "the payload's error stands in when the column is empty",
  );
});

test("no burst, no row: an outage older than a day, one session retrying and a tool that fails all week are none", async () => {
  const bursts = await readRecentBursts(db, { projectId: PROJECT_ID, now: NOW, thresholds: T });
  for (const tool of ["send_email", "save_note", "flaky_search", "orphan_tool"])
    assert.ok(!bursts.some((burst) => burst.toolId === tool), tool);
  assert.equal(RECENT_BURST_MS, DAY);
  assert.equal(BURST_BASELINE_DAYS, 7);

  // Two days ago the older outage was the news, and today's had not happened.
  assert.deepEqual(
    brief(
      await readRecentBursts(db, {
        projectId: PROJECT_ID,
        now: new Date(NOW_MS - 2 * DAY + 10 * MIN),
        thresholds: T,
      }),
    ),
    [["send_email", "server", 3, 3, 1]],
  );
  // A day and a bit after today's outages, nothing is left to show.
  assert.deepEqual(
    await readRecentBursts(db, {
      projectId: PROJECT_ID,
      now: new Date(NOW_MS + DAY + HOUR),
      thresholds: T,
    }),
    [],
  );

  // A burst in fewer sessions than an issue needs to be shown is not one here either: with four, only the outage in four sessions is left.
  assert.deepEqual(
    (
      await readRecentBursts(db, {
        projectId: PROJECT_ID,
        now: NOW,
        thresholds: { ...T, minIssueSessions: 4 },
      })
    ).map((burst) => [burst.toolId, burst.sessions]),
    [["crm_lookup", 4]],
  );

  // Each project reads its own; one with no events reads nothing.
  assert.deepEqual(
    brief(await readRecentBursts(db, { projectId: OTHER_PROJECT_ID, now: NOW, thresholds: T })),
    [["ledger_export", "server", 3, 3, 1]],
  );
  assert.deepEqual(
    await readRecentBursts(db, { projectId: QUIET_PROJECT_ID, now: NOW, thresholds: T }),
    [],
  );
});

test("the tool's usual error rate is the baseline: the same three errors are a burst only where the tool rarely fails", async () => {
  // flaky_search fails three times in any ten minutes; a stricter gap leaves runs of one, a looser one long runs at its usual rate.
  const loose = await readRecentBursts(db, {
    projectId: PROJECT_ID,
    now: NOW,
    thresholds: { ...T, burstWindowMs: 30 * MIN },
  });
  assert.ok(
    !loose.some((burst) => burst.toolId === "flaky_search"),
    "dense, but no denser than it is all week",
  );
  // With no multiple to clear, the same stretch counts.
  const anything = await readRecentBursts(db, {
    projectId: PROJECT_ID,
    now: NOW,
    thresholds: { ...T, burstWindowMs: 30 * MIN, burstRateMultiple: 0 },
  });
  assert.ok(anything.some((burst) => burst.toolId === "flaky_search"));
});

test("a cap that cuts the day short still reads the newest rows: the newest burst survives it", async () => {
  assert.deepEqual(
    brief(
      await readRecentBursts(db, { projectId: PROJECT_ID, now: NOW, thresholds: T, rowLimit: 12 }),
    ),
    [["crm_lookup", "validation", 3, 3, 1]],
  );
});

test.before(() => seed());
