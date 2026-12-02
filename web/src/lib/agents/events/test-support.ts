import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { getDb } from "@/lib/platform/db/client";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";

/** Two projects in one organization, for the event sources' tests. */
export const ORG = "22222222-2222-4222-8222-222222222222";
export const PROJECT = "11111111-1111-4111-8111-111111111111";
export const OTHER_PROJECT = "33333333-3333-4333-8333-333333333333";

/** A collect at 10:07: the windows from 08:00 to 10:00 are closed, 10:00 to 10:15 is open. */
export const NOW = new Date("2026-11-30T10:07:00Z");
export const SINCE = new Date("2026-11-30T08:07:00Z");

export async function eventsTestDb(): Promise<{
  client: PGlite;
  db: () => ReturnType<typeof getDb>;
}> {
  const client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values
      ('${PROJECT}', '${ORG}', 'Agent', 'agent'),
      ('${OTHER_PROJECT}', '${ORG}', 'Other', 'other');
  `);
  const db = drizzle(client) as unknown as ReturnType<typeof getDb>;
  return { client, db: () => db };
}

export const window = () => ({
  projects: [{ projectId: PROJECT, organizationId: ORG }],
  since: SINCE,
  now: NOW,
});
