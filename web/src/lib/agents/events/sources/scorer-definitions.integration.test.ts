import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import type { getDb } from "@/lib/platform/db/client";
import { eventSourceContract } from "../contract-support";
import { createDrizzleEventStore } from "../store";
import { eventsTestDb, OTHER_PROJECT, PROJECT, window } from "../test-support";
import { scorerDefinitionsEventSource } from "./scorer-definitions";

let client: PGlite;
let db: () => ReturnType<typeof getDb>;
const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

before(async () => {
  ({ client, db } = await eventsTestDb());
  await client.exec(`
    insert into trace_scorers (id, project_id, name, kind, config, created_by, updated_by, created_at, updated_at) values
      ('${A}', '${PROJECT}', 'Answers cite a source', 'check', '{}', 'u', 'u', '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z'),
      ('${B}', '${PROJECT}', 'Refund policy', 'check', '{}', 'u', 'u', '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z'),
      ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', '${OTHER_PROJECT}', 'Other', 'check', '{}', 'u', 'u', now(), now());
  `);
});

after(async () => {
  await client.close();
});

eventSourceContract("scorer definitions", {
  source: () => scorerDefinitionsEventSource(db),
  store: () => createDrizzleEventStore(db()),
  window,
  otherProjectId: OTHER_PROJECT,
  typePrefix: "scorer.definition.",
});

test("scorer definitions: old scorers are known at first sight, then changed and removed as they happen", async () => {
  const source = scorerDefinitionsEventSource(db);
  const first = await source.collect(window());
  assert.deepEqual(first.map((e) => e.type).sort(), [
    "scorer.definition.known",
    "scorer.definition.known",
  ]);
  await source.commit?.(first);
  assert.deepEqual(await source.collect(window()), [], "nothing new after the commit");

  await client.exec(`
    update trace_scorers set name = 'Answers cite two sources', updated_at = '2026-11-30T09:00:00Z' where id = '${A}';
    delete from trace_scorers where id = '${B}';
  `);
  const next = await source.collect(window());
  const byType = Object.fromEntries(next.map((e) => [e.type, e]));
  assert.deepEqual(Object.keys(byType).sort(), [
    "scorer.definition.changed",
    "scorer.definition.removed",
  ]);
  assert.equal(byType["scorer.definition.changed"].subjects[0].name, "Answers cite two sources");
  assert.equal(byType["scorer.definition.removed"].subjects[0].name, "Refund policy");
  await source.commit?.(next);
  assert.deepEqual(await source.collect(window()), []);

  await client.exec(`
    insert into trace_scorers (id, project_id, name, kind, config, created_by, updated_by, created_at, updated_at)
    values ('dddddddd-dddd-4ddd-8ddd-dddddddddddd', '${PROJECT}', 'Tone', 'check', '{}', 'u', 'u', '2026-11-30T10:00:00Z', '2026-11-30T10:00:00Z');
  `);
  const added = await source.collect(window());
  assert.deepEqual(
    added.map((e) => e.type),
    ["scorer.definition.added"],
  );
});
