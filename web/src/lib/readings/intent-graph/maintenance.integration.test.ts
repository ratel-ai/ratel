import assert from "node:assert/strict";
import { test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import {
  pruneExpiredRuntimeEventRejects,
  type RuntimeEventMaintenanceDb,
} from "@/lib/ingest/trace-events/maintenance";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";

const ORG_ID = "22222222-2222-4222-8222-222222222222";
const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-08-13T00:00:00.000Z");

test("retention prunes reject metadata after 7d", async () => {
  const client = await createMigratedPGlite();
  await client.exec(
    `insert into organizations (id, name, slug) values ('${ORG_ID}', 'Acme', 'acme');
     insert into projects (id, organization_id, name, slug) values ('${PROJECT_ID}', '${ORG_ID}', 'P', 'p');
     insert into trace_event_rejects
       (project_id, event_id, type, reason, size_bytes, received_at)
     values
       ('${PROJECT_ID}', 'old-reject', 'search', 'bad', 10, '2026-08-05'),
       ('${PROJECT_ID}', 'new-reject', 'search', 'bad', 10, '2026-08-12');`,
  );
  const db = drizzle(client, { schema }) as unknown as RuntimeEventMaintenanceDb;

  assert.equal(await pruneExpiredRuntimeEventRejects({ now: NOW }, db), 1);

  const rejects = await client.query<{ event_id: string }>(
    `select event_id from trace_event_rejects order by event_id`,
  );
  assert.deepEqual(
    rejects.rows.map(({ event_id }) => event_id),
    ["new-reject"],
  );
});
