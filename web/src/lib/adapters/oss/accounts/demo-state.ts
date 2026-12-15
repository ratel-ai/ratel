import { asc, desc, eq, not, sql } from "drizzle-orm";
import {
  boolean,
  type PgDatabase,
  type PgQueryResultHKT,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

/**
 * Who the demo visitor is, and whether the install is still demo-only: the rule that keeps a demo
 * launch link (`demo.ts`) from opening real data. Its own file, so the session check in
 * `store.ts` and the launch in `demo.ts` share it without an import cycle.
 */

/** The `externalId` of the one account a demo launch link signs in as. */
export const DEMO_VISITOR_EXTERNAL_ID = "demo-visitor";
/** Its email: `.invalid` is reserved (RFC 2606), so no identity provider can verify it. */
export const DEMO_VISITOR_EMAIL = "demo@ratel.invalid";

// biome-ignore lint/suspicious/noExplicitAny: the schema type differs between the two drivers
type Db = PgDatabase<PgQueryResultHKT, any>;

export type DemoState = {
  /** The demo project a launch opens (Site Copilot first), or null when none is loaded. */
  demoProjectId: string | null;
  /** Whether any project, in any organization, is not a demo. */
  realProjects: boolean;
};

/**
 * The core's `projects` table, only the stable columns this rule reads. Declared here, not
 * imported: the adapters are the lowest layer and import nothing of the platform (ADR-0004). The
 * file is not named `schema.ts`, so no migration is made from it.
 */
const projects = pgTable("projects", {
  id: uuid("id").notNull(),
  slug: text("slug").notNull(),
  isDemo: boolean("is_demo").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
});

/** Whether the install is demo-only, and which demo project a launch opens. */
export async function demoState(db: Db): Promise<DemoState> {
  const [demo] = await db
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.isDemo, true))
    .orderBy(
      desc(sql`${projects.slug} = 'site-copilot'`),
      asc(projects.createdAt),
      asc(projects.id),
    )
    .limit(1);
  const [real] = await db
    .select({ id: projects.id })
    .from(projects)
    .where(not(projects.isDemo))
    .limit(1);
  return { demoProjectId: demo?.id ?? null, realProjects: real !== undefined };
}

/** Whether a demo visitor may be signed in now: links are on, and only demo projects exist. */
export async function demoOpen(db: Db, enabled: boolean): Promise<boolean> {
  if (!enabled) return false;
  const state = await demoState(db);
  return state.demoProjectId !== null && !state.realProjects;
}
