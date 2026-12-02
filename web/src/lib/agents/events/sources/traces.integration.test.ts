import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import type { getDb } from "@/lib/platform/db/client";
import { eventSourceContract } from "../contract-support";
import { createDrizzleEventStore } from "../store";
import { eventsTestDb, OTHER_PROJECT, PROJECT, window } from "../test-support";
import { tracesEventSource } from "./traces";

let client: PGlite;
let db: () => ReturnType<typeof getDb>;

before(async () => {
  ({ client, db } = await eventsTestDb());
  const rows: string[] = [];
  // 09:15 window: 10 traces, 3 errors. 10:00 window is open.
  for (let i = 0; i < 10; i += 1) {
    rows.push(
      `('${PROJECT}', 'a${i}', '2026-11-30T09:2${i % 10}:00Z', ${100 * (i + 1)}, ${i < 3}, 10, 5, 0.01, now())`,
    );
  }
  rows.push(`('${PROJECT}', 'open', '2026-11-30T10:01:00Z', 100, true, 1, 1, 0.01, now())`);
  rows.push(`('${OTHER_PROJECT}', 'o1', '2026-11-30T09:20:00Z', 100, true, 1, 1, 0.01, now())`);
  await client.exec(`
    insert into otel_trace_summaries
      (project_id, trace_id, started_at, duration_ms, has_error, input_tokens, output_tokens, cost_usd, spans_max_received_at)
    values ${rows.join(",")};
  `);
});

after(async () => {
  await client.close();
});

eventSourceContract("traces", {
  source: () => tracesEventSource(db),
  store: () => createDrizzleEventStore(db()),
  window,
  otherProjectId: OTHER_PROJECT,
  typePrefix: "traces.",
});

test("traces: one aggregate per closed window, never one per trace", async () => {
  const events = await tracesEventSource(db).collect(window());
  assert.equal(events.length, 1);
  const [event] = events;
  assert.equal(event.payload.windowStart, "2026-11-30T09:15:00.000Z");
  assert.equal(event.payload.traces, 10);
  assert.equal(event.payload.errors, 3);
  assert.equal(event.payload.errorRate, 0.3);
  assert.equal(event.payload.costUsd, 0.1);
  assert.equal(event.severity, "high");
  assert.ok((event.payload.p95Ms as number) > (event.payload.p50Ms as number));
});
