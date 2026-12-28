import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { projects } from "@/lib/platform/projects/schema";
import { codeMcpServers } from "../repositories/code-mcp-servers/schema";
import type { EvalProfile } from "./domain/profile";
import type { ServerTool } from "./server/client";

/** The tables of the evals of MCP servers (the `evals` flag). */

/** What evals know of one MCP server of the code: its profile, its last build and its tools. */
export const mcpEvalServers = pgTable(
  "mcp_eval_servers",
  {
    serverId: uuid("server_id")
      .primaryKey()
      .references(() => codeMcpServers.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    /** Null: the default of its code (`defaultProfile`). It holds no secret value. */
    profile: jsonb("profile").$type<EvalProfile>(),
    // The identity provider's user id, or `key:<id>`.
    profileBy: text("profile_by"),
    profileAt: timestamp("profile_at", { withTimezone: true }),
    /** The commit of a build that somebody asked for and that has no version yet. */
    buildSha: text("build_sha"),
    buildAskedAt: timestamp("build_asked_at", { withTimezone: true }),
    /** Why the last asked build made no version. The version has the errors of its own build. */
    buildError: text("build_error"),
    /** The run that read the tools last (`sandbox_runs`). No foreign key: a record. */
    checkRunId: uuid("check_run_id"),
    /** The tools that the last good check read, as the server describes them. */
    tools: jsonb("tools").$type<ServerTool[]>(),
    checkedAt: timestamp("checked_at", { withTimezone: true }),
  },
  (t) => [index("mcp_eval_servers_project_idx").on(t.projectId)],
);

/** A person's permission to call one host that the production traces of a server show. */
export const mcpEvalHostPermits = pgTable(
  "mcp_eval_host_permits",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    serverId: uuid("server_id")
      .notNull()
      .references(() => codeMcpServers.id, { onDelete: "cascade" }),
    host: text("host").notNull(),
    /** False after a person took the permission back: the record of who and when stays. */
    active: boolean("active").notNull().default(true),
    // The identity provider's user id of the person.
    permittedBy: text("permitted_by").notNull(),
    permittedAt: timestamp("permitted_at", { withTimezone: true }).notNull(),
    revokedBy: text("revoked_by"),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("mcp_eval_host_permits_active_idx").on(t.serverId, t.host).where(sql`${t.active}`),
  ],
);
