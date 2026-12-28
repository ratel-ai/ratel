import { index, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import type { ShownBlock } from "@/lib/mcp/show/blocks";
import { projects } from "@/lib/platform/projects/schema";

/**
 * The cards that `show` drew (the `mcpApps` flag), so that one the person pinned in the side panel
 * can change with each later answer in the same chat. A card belongs to its caller (`owner`,
 * cards.ts) and its chat, and is gone a day after its last change: no read reaches it, and the next
 * show of any caller deletes it.
 */
export const mcpShowCards = pgTable(
  "mcp_show_cards",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** The caller: `user:<id>` for a person, `project:<id>` for a project's key. */
    owner: text("owner").notNull(),
    /** The chat that drew it: the token its first show named, which the model passes back. */
    chat: text("chat").notNull(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    version: integer("version").notNull().default(1),
    title: text("title"),
    blocks: jsonb("blocks").$type<ShownBlock[]>().notNull(),
    /** One line per block, as the model read them. */
    lines: jsonb("lines").$type<string[]>().notNull(),
    /** While its panel reads it, a moment ahead; null once it is back in the chat. */
    pinnedUntil: timestamp("pinned_until", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("mcp_show_cards_owner_idx").on(t.owner, t.updatedAt)],
);
