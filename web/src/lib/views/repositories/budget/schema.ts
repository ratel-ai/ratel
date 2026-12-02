import { date, doublePrecision, pgTable, primaryKey, text, uuid } from "drizzle-orm/pg-core";

/**
 * What the models of linked repositories cost Ratel, for each organization, UTC day and daily
 * budget of `UsageLimitsPort` (`tool_simulator`, `repo_builder`). A call holds its most first and
 * settles to what it spent.
 */
export const repositoryDailySpend = pgTable(
  "repository_daily_spend",
  {
    organizationId: uuid("organization_id").notNull(),
    day: date("day").notNull(),
    budget: text("budget").notNull(),
    usd: doublePrecision("usd").notNull(),
  },
  (t) => [primaryKey({ columns: [t.organizationId, t.day, t.budget] })],
);
