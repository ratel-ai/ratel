import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { resolveConfig } from "@/config";
import { agentsOrganizationIds } from "@/lib/agents/gate";
import type { getDb } from "@/lib/platform/db/client";
import { eventsCollectStep, eventsPruneStep } from "./collect";
import { tracesEventSource } from "./sources/traces";
import { createDrizzleEventStore } from "./store";
import { eventsTestDb, NOW, PROJECT } from "./test-support";
import type { EventSource } from "./types";

let client: PGlite;
let db: () => ReturnType<typeof getDb>;

const flag = (on: boolean) => (ids: string[]) =>
  agentsOrganizationIds(
    ids.map((id) => ({ id })),
    { config: resolveConfig({ env: on ? { FF_AGENTS: "1" } : {} }), port: undefined },
  );

const step = (on: boolean, sources: () => readonly EventSource[] = () => [tracesEventSource(db)]) =>
  eventsCollectStep({
    store: () => createDrizzleEventStore(db()),
    sources,
    allowed: flag(on),
    now: () => NOW,
  });

before(async () => {
  ({ client, db } = await eventsTestDb());
  await client.exec(`
    insert into otel_trace_summaries
      (project_id, trace_id, started_at, duration_ms, has_error, input_tokens, output_tokens, cost_usd, spans_max_received_at)
    values ('${PROJECT}', 't1', '2026-11-30T09:20:00Z', 100, true, 1, 1, 0.01, now()),
           ('${PROJECT}', 't2', '2026-11-30T09:50:00Z', 100, false, 1, 1, 0.01, now());
  `);
});

beforeEach(async () => {
  await client.exec("delete from agent_events");
});

after(async () => {
  await client.close();
});

test("with the flag off, the collect reads no source and writes no event", async () => {
  let read = false;
  const spy: EventSource = {
    name: "spy",
    collect: async () => {
      read = true;
      return [];
    },
  };
  assert.deepEqual(await step(false, () => [spy]).run(), {
    agentEventsCollected: 0,
    agentEventsWritten: 0,
  });
  assert.equal(read, false);
});

test("with the flag on, it writes each event once, however many ticks see it", async () => {
  assert.deepEqual(await step(true).run(), { agentEventsCollected: 2, agentEventsWritten: 2 });
  assert.deepEqual(await step(true).run(), { agentEventsCollected: 2, agentEventsWritten: 0 });
  const events = await createDrizzleEventStore(db()).listAfter(PROJECT, 0, 10);
  assert.equal(events.length, 2);
  assert.ok(events[0].seq < events[1].seq);
  assert.equal(events[0].type, "traces.window");
});

test("old events are pruned, recent ones stay", async () => {
  await step(true).run();
  await client.exec(
    `update agent_events set created_at = now() - interval '31 days' where dedupe_key like 'traces:2026-11-30T09:15%'`,
  );
  const pruned = await eventsPruneStep(() => createDrizzleEventStore(db()).prune(new Date())).run();
  assert.deepEqual(pruned, { agentEventsPruned: 1 });
  assert.equal((await createDrizzleEventStore(db()).listAfter(PROJECT, 0, 10)).length, 1);
});
