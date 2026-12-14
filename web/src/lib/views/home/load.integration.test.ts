import assert from "node:assert/strict";
import { test } from "node:test";
import { seedTraceEvents } from "@/lib/platform/clickhouse/seed/test-support";
import {
  countSdkActivity,
  countSdkActivityByDay,
  latestSdkEventAt,
} from "@/lib/views/home/overview-reads";

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_PROJECT_ID = "33333333-3333-4333-8333-333333333333";

/** The events, in the test process's ClickHouse: seeded once, the same for every test. */
let seeded: Promise<void> | undefined;
function setup(): Promise<void> {
  const event = (
    n: number,
    projectId: string,
    type: string,
    occurredAt: string | null,
    receivedAt: string,
  ) => ({
    id: `50000000-0000-4000-8000-00000000000${n}`,
    projectId,
    type,
    clientEventId: `e${n}`,
    payload: {},
    occurredAt: occurredAt ? new Date(occurredAt) : null,
    receivedAt: new Date(receivedAt),
  });
  seeded ??= seedTraceEvents([
    event(1, PROJECT_ID, "search", "2026-10-14T10:00:00Z", "2026-10-14T10:00:01Z"),
    event(2, PROJECT_ID, "search", "2026-10-15T09:00:00Z", "2026-10-15T09:00:01Z"),
    event(3, PROJECT_ID, "invoke_start", "2026-10-15T09:00:02Z", "2026-10-15T09:00:03Z"),
    event(4, PROJECT_ID, "invoke_end", "2026-10-15T09:00:04Z", "2026-10-15T09:00:05Z"),
    event(5, PROJECT_ID, "skill_invoke", null, "2026-10-15T11:00:00Z"),
    event(6, PROJECT_ID, "search", "2026-09-01T10:00:00Z", "2026-09-01T10:00:01Z"),
    event(7, OTHER_PROJECT_ID, "search", "2026-10-15T12:00:00Z", "2026-10-15T12:00:01Z"),
  ]);
  return seeded;
}

test("SDK activity counts searches, tool calls and skill runs in the window, for this project only", async () => {
  await setup();
  const activity = await countSdkActivity(PROJECT_ID, {
    since: new Date("2026-10-09T00:00:00Z"),
    until: new Date("2026-10-16T00:00:00Z"),
  });
  // invoke_end is not counted twice: a tool call is its start.
  assert.deepEqual(activity, { searches: 2, toolCalls: 1, skillRuns: 1 });
});

test("an empty window counts nothing", async () => {
  await setup();
  const activity = await countSdkActivity(PROJECT_ID, {
    since: new Date("2026-10-01T00:00:00Z"),
    until: new Date("2026-10-08T00:00:00Z"),
  });
  assert.deepEqual(activity, { searches: 0, toolCalls: 0, skillRuns: 0 });
});

test("the newest SDK event falls back to when it was received", async () => {
  await setup();
  assert.equal((await latestSdkEventAt(PROJECT_ID))?.toISOString(), "2026-10-15T11:00:00.000Z");
  const empty = "44444444-4444-4444-8444-444444444444";
  assert.equal(await latestSdkEventAt(empty), null);
});

test("SDK activity by day: each UTC day's searches, tool calls and skill runs, oldest first", async () => {
  await setup();
  const days = await countSdkActivityByDay(PROJECT_ID, {
    since: new Date("2026-10-09T00:00:00Z"),
    until: new Date("2026-10-16T00:00:00Z"),
  });
  assert.deepEqual(days, [
    { day: "2026-10-14", searches: 1, toolCalls: 0, skillRuns: 0 },
    // The skill run has no event time: it is counted when it was received.
    { day: "2026-10-15", searches: 1, toolCalls: 1, skillRuns: 1 },
  ]);
});
