import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  doublePrecision,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { projects } from "@/lib/platform/projects/schema";
import type { ServerContainerFacts } from "./domain/container";
import type { ServerFramework, Transport } from "./domain/frameworks";
import type { ServerLinkReason, ServerLinkSource, ServerUnlinked } from "./domain/score";

/**
 * The MCP servers a linked repository's code provides, one row per file that builds one. They are
 * not `code_agents`: every reader of those expects an agent (its sandbox, its prompts). The
 * detection (`detect.ts`) writes them at a commit. A server the last detection did not find stays,
 * `missing`. Unlinking the repository keeps the rows.
 */
export const codeMcpServers = pgTable(
  "code_mcp_servers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    repositoryId: bigint("repository_id", { mode: "number" }).notNull(),
    /** The project folder that holds the server; `""` is the repository's root. */
    folder: text("folder").notNull(),
    /** `python` or `typescript` (JavaScript counts as TypeScript). */
    language: text("language").notNull(),
    /** The file that builds the server. */
    entryPoint: text("entry_point").notNull(),
    /** The name in the code; null when the code computes it. */
    name: text("name"),
    packageName: text("package_name"),
    framework: text("framework").$type<ServerFramework>().notNull(),
    /** The transports the code shows (`stdio`, `http`, `sse`); empty when it shows none. */
    transports: text("transports").array().$type<Transport[]>().notNull().default([]),
    /** The names of the tools its own files register. */
    tools: text("tools").array().notNull().default([]),
    /** The names of tools its folder defines and it may register: evidence for the link only. */
    possibleTools: text("possible_tools").array().notNull().default([]),
    /** It also takes tools whose names its own files do not show. */
    dynamicTools: boolean("dynamic_tools").notNull().default(false),
    dockerfilePath: text("dockerfile_path"),
    /** The Dockerfiles with their stages, and the path of its endpoint. Null: found before Ratel read them. */
    container: jsonb("container").$type<ServerContainerFacts>(),
    /** `detected` or `missing`. */
    status: text("status").$type<"detected" | "missing">().notNull(),
    /** Why the last scoring left it unlinked; null with a link, or before the first scoring. */
    unlinked: jsonb("unlinked").$type<ServerUnlinked>(),
    detectedAtSha: text("detected_at_sha").notNull(),
    detectedAt: timestamp("detected_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("code_mcp_servers_entry_idx").on(
      t.projectId,
      t.repositoryId,
      t.language,
      t.folder,
      t.entryPoint,
    ),
  ],
);

/**
 * The server key of the traces of each server of the code. The scoring (`domain/score.ts`) writes
 * it with its confidence and its reasons. `manual` is a person's choice, and no scoring replaces
 * it; its `server_key` is null when the person says that the server is not in the traces.
 */
export const codeMcpServerLinks = pgTable(
  "code_mcp_server_links",
  {
    serverId: uuid("server_id")
      .primaryKey()
      .references(() => codeMcpServers.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    serverKey: text("server_key"),
    source: text("source").$type<ServerLinkSource>().notNull(),
    confidence: doublePrecision("confidence").notNull(),
    reasons: jsonb("reasons").$type<ServerLinkReason[]>().notNull().default([]),
    decidedAt: timestamp("decided_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // A server of the traces has one server of the code: the map draws it on one plate.
    uniqueIndex("code_mcp_server_links_key_idx")
      .on(t.projectId, t.serverKey)
      .where(sql`${t.serverKey} is not null`),
  ],
);

export type CodeMcpServerRow = typeof codeMcpServers.$inferSelect;
