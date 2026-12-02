import {
  bigint,
  doublePrecision,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { projects } from "@/lib/platform/projects/schema";
import { codeAgents } from "../code-agents/schema";
import type { LinkSource } from "./score";

/**
 * The commit that produced each trace (behind `githubRepositories`). `attribute`: the SDK sent it
 * as `vcs.ref.head.revision` (confidence 1). `inferred`: Ratel guessed it from the time and the
 * deployments. `manual`: the customer set it, and nothing replaces it. `repository_id` is the
 * linked repository the commit belongs to, when Ratel knows it.
 */
export const traceCommits = pgTable(
  "trace_commits",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    traceId: text("trace_id").notNull(),
    sha: text("sha").notNull(),
    source: text("source").$type<TraceCommitSource>().notNull(),
    confidence: doublePrecision("confidence").notNull(),
    repositoryId: bigint("repository_id", { mode: "number" }),
    decidedAt: timestamp("decided_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.traceId] })],
);

export type TraceCommitSource = "attribute" | "inferred" | "manual";
export type TraceCommitRow = typeof traceCommits.$inferSelect;

/**
 * The Ratel agent key of each code agent (behind `githubRepositories`): one per code agent. The
 * scoring (`score.ts`) writes it from the name, the tools, the model or the prompt it matched on,
 * with its confidence; `manual` is the customer's choice, and no scoring replaces it.
 */
export const codeAgentLinks = pgTable("code_agent_links", {
  codeAgentId: uuid("code_agent_id")
    .primaryKey()
    .references(() => codeAgents.id, { onDelete: "cascade" }),
  projectId: uuid("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" }),
  agentKey: text("agent_key").notNull(),
  source: text("source").$type<LinkSource>().notNull(),
  confidence: doublePrecision("confidence").notNull(),
  decidedAt: timestamp("decided_at", { withTimezone: true }).notNull().defaultNow(),
});

export type CodeAgentLinkRow = typeof codeAgentLinks.$inferSelect;
