import assert from "node:assert/strict";
import { before, test } from "node:test";
import { seedTraceEvents } from "@/lib/platform/clickhouse/seed/test-support";
import { clearProjectTraceRows } from "@/lib/platform/clickhouse/test-rows";
import { hasModelCall } from "./first-data";
import { countSdkActivity, countSdkActivityByDay, latestSdkEventAt } from "./overview-reads";

/**
 * Overview's reads of `trace_events` on ClickHouse (RTL-2267): whether a span gave a model call,
 * the SDK activity of a window (in all and by day), and the newest SDK event.
 */

const PROJECT = "11111111-1111-4111-8111-111111111111";
const EMPTY = "77777777-7777-4777-8777-777777777777";
const WINDOW = { since: new Date("2026-11-01T00:00:00Z"), until: new Date("2026-11-04T00:00:00Z") };

before(seed);

test("whether the project's spans gave a model call", async () => {
  assert.equal(await hasModelCall(PROJECT), true);
  assert.equal(await hasModelCall(EMPTY), false);
});

test("the SDK activity of a window", async () => {
  const activity = await countSdkActivity(PROJECT, WINDOW);
  assert.deepEqual(activity, { searches: 2, toolCalls: 1, skillRuns: 1 });
});

test("the SDK activity of a window by day", async () => {
  const days = await countSdkActivityByDay(PROJECT, WINDOW);
  assert.deepEqual(
    days.map((day) => day.day),
    ["2026-11-01", "2026-11-02"],
  );
});

test("the newest SDK event", async () => {
  const latest = await latestSdkEventAt(PROJECT);
  assert.equal(latest?.toISOString(), "2026-11-04T10:00:00.123Z");
  assert.equal(await latestSdkEventAt(EMPTY), null);
});

/**
 * In the window: two searches (one on its received time only, late on 1 Nov UTC), a tool call,
 * a skill run, a model call and an event type Overview does not count. After it: a search.
 */
async function seed(): Promise<void> {
  // The unit files of a shard share one ClickHouse: the counts below are of these rows only.
  await clearProjectTraceRows(PROJECT);
  await clearProjectTraceRows(EMPTY);
  const row = (n: number, type: string, at: string | null, received = at) => ({
    id: `e0000000-0000-4000-8000-00000000000${n}`,
    projectId: PROJECT,
    type,
    clientEventId: `c${n}`,
    occurredAt: at ? new Date(at) : null,
    receivedAt: new Date(received as string),
    ingestSource: "runtime",
    payload: {},
  });
  await seedTraceEvents([
    row(1, "search", "2026-11-02T09:00:00Z"),
    row(2, "search", null, "2026-11-01T23:59:59.5Z"),
    row(3, "invoke_start", "2026-11-02T09:00:01Z"),
    row(4, "skill_invoke", "2026-11-02T09:00:02Z"),
    row(5, "otlp_model_call", "2026-11-02T09:00:03Z"),
    row(6, "invoke_end", "2026-11-02T09:00:04Z"),
    row(7, "search", "2026-11-04T10:00:00.123Z"),
  ]);
}
