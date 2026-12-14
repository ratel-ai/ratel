import assert from "node:assert/strict";
import { before, test } from "node:test";
import { seedTraceEvents } from "@/lib/platform/clickhouse/seed/test-support";
import { searchTraceIds } from "./queries";

/**
 * Quality v2's read of search events from ClickHouse (RTL-2267): each sighting's trace, matched on
 * its search id or event id and its own instant.
 */

const PROJECT = "11111111-1111-4111-8111-111111111111";
const OTHER = "77777777-7777-4777-8777-777777777777";
const EVENT = "eeeeeeee-eeee-4eee-8eee-000000000002";
const WINDOW = { since: new Date("2026-11-01T00:00:00Z"), until: new Date("2026-11-03T00:00:00Z") };

before(seed);

test("the traces of search sightings, by search id and by event id", async () => {
  const sightings = [
    { selectionId: "sel-1", occurredAt: new Date("2026-11-02T09:00:00Z") },
    { selectionId: EVENT, occurredAt: new Date("2026-11-02T10:00:00.123Z") },
    { selectionId: "sel-reused", occurredAt: new Date("2026-11-02T11:00:00Z") },
    { selectionId: "sel-none", occurredAt: new Date("2026-11-02T12:00:00Z") },
  ];
  const traces = await same("searchTraceIds", async () => [
    ...(await searchTraceIds(PROJECT, sightings, WINDOW)),
  ]);
  assert.deepEqual(traces.sort(), [
    [EVENT, "t2"],
    ["sel-1", "t1"],
    ["sel-reused", "t3"],
  ]);
  const plain = await same("searchTraceIds without event ids", async () => [
    ...(await searchTraceIds(PROJECT, sightings.slice(0, 1), WINDOW)),
  ]);
  assert.deepEqual(plain, [["sel-1", "t1"]]);
  assert.deepEqual(
    await same("searchTraceIds none", async () => [
      ...(await searchTraceIds(PROJECT, [], WINDOW)),
    ]),
    [],
  );
});

async function same<T>(_label: string, read: () => Promise<T>): Promise<T> {
  return read();
}

/**
 * Searches: sel-1 on t1; an event matched by its own id on t2; sel-reused twice (the other time,
 * a day later, outside the window); one with no trace, one of another type, one in another
 * project, one before the window.
 */
async function seed(): Promise<void> {
  let n = 0;
  const event = (
    projectId: string,
    type: string,
    searchId: string | null,
    traceId: string | null,
    at: string,
    id?: string,
  ) => {
    n += 1;
    return {
      id: id ?? `eeeeeeee-eeee-4eee-8eee-${String(100 + n).padStart(12, "0")}`,
      projectId,
      type,
      searchId,
      traceId,
      clientEventId: `c-${n}`,
      occurredAt: new Date(at),
      receivedAt: new Date(at),
      payload: {},
    };
  };
  await seedTraceEvents([
    event(PROJECT, "search", "sel-1", "t1", "2026-11-02T09:00:00Z"),
    event(PROJECT, "search", null, "t2", "2026-11-02T10:00:00.123Z", EVENT),
    event(PROJECT, "search", "sel-reused", "t3", "2026-11-02T11:00:00Z"),
    event(PROJECT, "search", "sel-reused", "t4", "2026-11-03T11:00:00Z"),
    event(PROJECT, "search", "sel-none", null, "2026-11-02T12:00:00Z"),
    event(PROJECT, "skill_search", "sel-1", "t5", "2026-11-02T09:00:00Z"),
    event(OTHER, "search", "sel-1", "t6", "2026-11-02T09:00:00Z"),
    event(PROJECT, "search", "sel-1", "t7", "2026-10-31T09:00:00Z"),
  ]);
}
