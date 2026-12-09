import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { loadExperimentSearches } from "@/lib/readings/trace-signals/signals/analysis-context";
import { PROJECT_ID, setupDb } from "@/lib/readings/trace-signals/signals/integration-support";

const AT = new Date("2026-09-01T09:00:00Z");

test("experiment events are read by session, in the range, and nothing else is", async () => {
  const { client, db } = await setupDb();
  const insert = (type: string, session: string, at: Date) =>
    client.query(
      `insert into trace_events (id, project_id, type, session_id, occurred_at, received_at, client_event_id, payload)
       values ($1, $2, $3, $4, $5, $6, $7, '{}'::jsonb)`,
      [randomUUID(), PROJECT_ID, type, session, at.toISOString(), at.toISOString(), randomUUID()],
    );
  await insert("experiment_results", "s-1", AT);
  await insert("experiment_comparison", "s-1", new Date(AT.getTime() - 5_000));
  await insert("invoke_start", "s-1", AT);
  // `_` is a LIKE wildcard: a type that only looks like the prefix is not one.
  await insert("experimentXresults", "s-3", AT);
  await insert("experiment_results", "s-2", new Date("2026-07-01T00:00:00Z"));
  const found = await loadExperimentSearches(
    PROJECT_ID,
    { from: new Date("2026-08-01T00:00:00Z"), to: new Date("2026-09-02T00:00:00Z") },
    db,
  );
  assert.deepEqual([...found.entries()], [["s-1", [AT.getTime() - 5_000, AT.getTime()]]]);
});
