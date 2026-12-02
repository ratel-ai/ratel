import { boolean, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { projects } from "@/lib/platform/projects/schema";

/**
 * A project's choice to use Ratel Cloud for its simulated sandboxes (an open-source install with
 * `RATEL_CLOUD_API_KEY`, ADR-0015). Off by default: no row is off. While it is on, the builds of
 * the project send the agent's code, redacted examples of traces and the tool calls to Ratel
 * Cloud. `turned_on_by` and `turned_on_at` keep who turned it on last, and when.
 */
export const ratelCloudProjectSettings = pgTable("ratel_cloud_project_settings", {
  projectId: uuid("project_id")
    .primaryKey()
    .references(() => projects.id, { onDelete: "cascade" }),
  simulated: boolean("simulated").notNull().default(false),
  turnedOnBy: text("turned_on_by"),
  turnedOnAt: timestamp("turned_on_at", { withTimezone: true }),
  updatedBy: text("updated_by").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
