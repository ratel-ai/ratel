import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { seedTraceSummaries } from "@/lib/platform/clickhouse/seed/test-support";
import type { getDb } from "@/lib/platform/db/client";
import { eventsCollectStep, eventsPruneStep } from "./collect";
import { tracesEventSource } from "./sources/traces";
import { createDrizzleEventStore } from "./store";
import { eventsTestDb, NOW, PROJECT } from "./test-support";
import type { EventSource } from "./types";

let client: PGlite;
let db: () => ReturnType<typeof getDb>;

const step = (sources: () => readonly EventSource[] = () => [tracesEventSource()]) =>
  eventsCollectStep({
    store: () => createDrizzleEventStore(db()),
    sources,
    now: () => NOW,
  });

before(async () => {
  ({ client, db } = await eventsTestDb());
  const summary = (traceId: string, startedAt: string, hasError: boolean) => ({
    projectId: PROJECT,
    traceId,
    startedAt: new Date(startedAt),
    durationMs: 100,
    hasError,
    inputTokens: 1,
    outputTokens: 1,
    costUsd: "0.01",
    spansMaxReceivedAt: new Date(startedAt),
  });
  await seedTraceSummaries([
    summary("t1", "2026-11-30T09:20:00Z", true),
    summary("t2", "2026-11-30T09:50:00Z", false),
  ]);
});

beforeEach(async () => {
  await client.exec("delete from agent_events");
});

after(async () => {
  await client.close();
});

test("it writes each event once, however many ticks see it", async () => {
  assert.deepEqual(await step().run(), { agentEventsCollected: 2, agentEventsWritten: 2 });
  assert.deepEqual(await step().run(), { agentEventsCollected: 2, agentEventsWritten: 0 });
  const events = await createDrizzleEventStore(db()).listAfter(PROJECT, 0, 10);
  assert.equal(events.length, 2);
  assert.ok(events[0].seq < events[1].seq);
  assert.equal(events[0].type, "traces.window");
});

test("old events are pruned, recent ones stay", async () => {
  await step().run();
  await client.exec(
    `update agent_events set created_at = now() - interval '31 days' where dedupe_key like 'traces:2026-11-30T09:15%'`,
  );
  const pruned = await eventsPruneStep(() => createDrizzleEventStore(db()).prune(new Date())).run();
  assert.deepEqual(pruned, { agentEventsPruned: 1 });
  assert.equal((await createDrizzleEventStore(db()).listAfter(PROJECT, 0, 10)).length, 1);
});
