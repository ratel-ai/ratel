import {
  bigint,
  doublePrecision,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { projects } from "@/lib/platform/projects/schema";
import { codeAgents } from "../code-agents/schema";
import type { Candidate, LinkSource, Reason, UnlinkedKind } from "./score";

/**
 * The commit that produced each trace (behind `githubRepositories`). `attribute`: the SDK sent it
 * as `vcs.ref.head.revision` (confidence 1). `release_tag`: the trace's `service.version` named a
 * tag of the linked repository (`release-tags.ts`), and `ref` is that tag. `deployment`: the
 * newest successful GitHub deployment before the trace. `inferred`: Ratel guessed it from the
 * time (the newest push to the default branch). `manual`: the customer set it, and nothing
 * replaces it. A stronger source replaces a weaker one: attribute > release_tag > deployment >
 * inferred.
 * `repository_id` is the linked repository the commit belongs to, when Ratel knows it.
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
    /** What named the commit, for `release_tag`: the tag. Null for the other sources. */
    ref: text("ref"),
    decidedAt: timestamp("decided_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.traceId] })],
);

export type TraceCommitSource = "attribute" | "release_tag" | "deployment" | "inferred" | "manual";
export type TraceCommitRow = typeof traceCommits.$inferSelect;

/**
 * The Ratel agent key of each code agent (behind `githubRepositories`): one per code agent. The
 * scoring (`score.ts`) writes it with the signal that weighed the most (`source`), its confidence
 * and every reason; `manual` is the customer's choice, and no scoring replaces it.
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
  /** Why the scoring linked it ([] for a manual link). */
  reasons: jsonb("reasons").$type<Reason[]>().notNull().default([]),
  /** The keys whose spans sit under its turn (`caller_agent_key`): they follow this link. */
  subAgents: text("sub_agents").array().notNull().default([]),
  decidedAt: timestamp("decided_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Why the last scoring run left a code agent unlinked: a tie, a key taken by a better match, a
 * conflict (another framework), too little evidence or no traces. The run replaces the rows of
 * its project; a code agent with a link has none.
 */
export const codeAgentLinkConflicts = pgTable("code_agent_link_conflicts", {
  codeAgentId: uuid("code_agent_id")
    .primaryKey()
    .references(() => codeAgents.id, { onDelete: "cascade" }),
  projectId: uuid("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" }),
  kind: text("kind").$type<UnlinkedKind>().notNull(),
  text: text("text").notNull(),
  candidates: jsonb("candidates").$type<Candidate[]>().notNull().default([]),
  decidedAt: timestamp("decided_at", { withTimezone: true }).notNull().defaultNow(),
});

export type CodeAgentLinkRow = typeof codeAgentLinks.$inferSelect;
