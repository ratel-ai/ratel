import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import type { getDb } from "@/lib/platform/db/client";
import { eventSourceContract } from "../contract-support";
import { createDrizzleEventStore } from "../store";
import { eventsTestDb, OTHER_PROJECT, PROJECT, window } from "../test-support";
import { scorersEventSource } from "./scorers";

let client: PGlite;
let db: () => ReturnType<typeof getDb>;
const SCORER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

before(async () => {
  ({ client, db } = await eventsTestDb());
  const scores = [
    // 09:00 window: 3 passes, 1 fail.
    ["t1", true, "09:01"],
    ["t2", true, "09:02"],
    ["t3", true, "09:05"],
    ["t4", false, "09:10"],
    // 09:30 window: 1 pass, 1 fail.
    ["t5", true, "09:31"],
    ["t6", false, "09:40"],
    // The open window: not emitted.
    ["t7", false, "10:02"],
  ]
    .map(
      ([id, passed, at]) =>
        `('${SCORER}', '${id}', '${PROJECT}', ${passed ? 1 : 0}, ${passed}, '2026-11-30T${at}:00Z', '2026-11-30T${at}:00Z')`,
    )
    .join(",");
  await client.exec(`
    insert into trace_scorers (id, project_id, name, kind, config, created_by, updated_by) values
      ('${SCORER}', '${PROJECT}', 'Answers cite a source', 'check', '{}', 'u', 'u'),
      ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '${OTHER_PROJECT}', 'Other', 'check', '{}', 'u', 'u');
    insert into trace_scores (scorer_id, trace_id, project_id, value, passed, trace_started_at, scored_at) values ${scores},
      ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'o1', '${OTHER_PROJECT}', 0, false, '2026-11-30T09:01:00Z', '2026-11-30T09:01:00Z');
  `);
});

after(async () => {
  await client.close();
});

eventSourceContract("scorers", {
  source: () => scorersEventSource(db),
  store: () => createDrizzleEventStore(db()),
  window,
  otherProjectId: OTHER_PROJECT,
  typePrefix: "scorer.",
});

test("scorers: one event per scorer and closed window, with the pass rate", async () => {
  const events = await scorersEventSource(db).collect(window());
  const byStart = Object.fromEntries(
    events.map((event) => [event.payload.windowStart as string, event]),
  );
  assert.deepEqual(Object.keys(byStart).sort(), [
    "2026-11-30T09:00:00.000Z",
    "2026-11-30T09:30:00.000Z",
  ]);
  const nine = byStart["2026-11-30T09:00:00.000Z"];
  assert.equal(nine.payload.count, 4);
  assert.equal(nine.payload.passRate, 0.75);
  assert.equal(nine.severity, "medium");
  assert.equal(nine.occurredAt.toISOString(), "2026-11-30T09:15:00.000Z");
  assert.equal(byStart["2026-11-30T09:30:00.000Z"].severity, "medium");
});
