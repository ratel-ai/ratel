import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import type { getDb } from "@/lib/platform/db/client";
import { eventSourceContract } from "../contract-support";
import { createDrizzleEventStore } from "../store";
import { eventsTestDb, NOW, OTHER_PROJECT, PROJECT, window } from "../test-support";
import { alertsEventSource } from "./alerts";

let client: PGlite;
let db: () => ReturnType<typeof getDb>;

before(async () => {
  ({ client, db } = await eventsTestDb());
  await client.exec(`
    insert into alert_rules (id, project_id, name, query, operator, threshold, window_minutes, created_by, updated_by) values
      ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '${PROJECT}', 'Error rate', '{}', 'above', 0.02, 15, 'u', 'u'),
      ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '${OTHER_PROJECT}', 'Other', '{}', 'above', 1, 15, 'u', 'u');
    insert into alert_events (id, rule_id, from_state, to_state, value, operator, threshold, window_minutes, at, notice, delivery) values
      ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'ok', 'alerting', 0.05, 'above', 0.02, 15, '2026-11-30T09:00:00Z', 'fire', 'sent'),
      ('dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'alerting', 'ok', 0.01, 'above', 0.02, 15, '2026-11-30T09:30:00Z', 'recovery', 'sent'),
      ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'ok', 'alerting', 0.05, 'above', 0.02, 15, '2026-11-30T07:00:00Z', 'fire', 'sent'),
      ('ffffffff-ffff-4fff-8fff-ffffffffffff', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'ok', 'alerting', 2, 'above', 1, 15, '2026-11-30T09:00:00Z', 'fire', 'sent');
  `);
});

after(async () => {
  await client.close();
});

eventSourceContract("alerts", {
  source: () => alertsEventSource(db),
  store: () => createDrizzleEventStore(db()),
  window,
  otherProjectId: OTHER_PROJECT,
  typePrefix: "alert.",
});

test("alerts: a fire and a recovery in the window, each with its rule", async () => {
  await client.exec("delete from agent_events");
  const events = await alertsEventSource(db).collect(window());
  const byType = Object.fromEntries(events.map((event) => [event.type, event]));
  assert.deepEqual(Object.keys(byType).sort(), ["alert.fired", "alert.recovered"]);
  assert.equal(byType["alert.fired"].severity, "high");
  assert.deepEqual(byType["alert.fired"].subjects, [
    { kind: "alert_rule", id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", name: "Error rate" },
  ]);
  assert.equal(byType["alert.fired"].payload.value, 0.05);
  assert.ok(events.every((event) => event.occurredAt <= NOW));
});
