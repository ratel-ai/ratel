import { sql } from "drizzle-orm";
import {
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { SandboxToolNote } from "@/lib/contracts/sandbox-builder";
import { projects } from "@/lib/platform/projects/schema";
import { sandboxVersions } from "@/lib/views/sandboxes/schema";
import { codeAgents } from "../code-agents/schema";
import type { BuildNotify, NotifyError } from "./domain/notify";
import type { BuildKind, BuildPhase, BuildReason, BuildState, ReplayCase } from "./domain/state";

/**
 * One build of the simulated sandbox of a code agent at a commit.
 * `state`: `waiting_for_traces` (fewer than 20 traces of its agent key), `queued`, `building`
 * (`phase`: `builder` while the builder works, `image` while the pushed version prepares,
 * `replay` while the real traces replay), `ready` or `failed` with `reason`. A ready build links
 * its sandbox version; the code agent's active version is the one of its newest ready build.
 */
export const sandboxBuilds = pgTable(
  "sandbox_builds",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    codeAgentId: uuid("code_agent_id")
      .notNull()
      .references(() => codeAgents.id, { onDelete: "cascade" }),
    commitSha: text("commit_sha").notNull(),
    /**
     * `simulated`: the builder makes a simulated sandbox. `source`: Ratel builds the Dockerfile of
     * the agent at the commit (`Build on Ratel`, `source-build/`).
     */
    kind: text("kind").$type<BuildKind>().notNull().default("simulated"),
    /** What asked for it: `push`, `pull_request`, `manual`, `traces`. */
    trigger: text("trigger").notNull(),
    /** The pull request of a `pull_request` build. */
    pullRequest: integer("pull_request"),
    /**
     * The branch and the pull request title of the change that started a source build, from its
     * GitHub event. Its version shows them. Null for another trigger.
     */
    branch: text("branch"),
    pullRequestTitle: text("pull_request_title"),
    state: text("state").$type<BuildState>().notNull(),
    phase: text("phase").$type<BuildPhase>(),
    reason: text("reason").$type<BuildReason>(),
    spendUsd: doublePrecision("spend_usd").notNull().default(0),
    /** The end of the builder's log, redacted. */
    log: text("log"),
    /** The share of replayed real traces whose tool calls match production, 0 to 1. */
    faithfulness: doublePrecision("faithfulness"),
    /** What the builder said of each tool (`SandboxBuildResult.toolNotes`). */
    toolNotes: jsonb("tool_notes").$type<SandboxToolNote[]>(),
    /** The cases the replay runs and their runs. */
    replay: jsonb("replay").$type<ReplayCase[]>(),
    /** The project API key this build pushes with. Revoked when the build ends. */
    buildKeyId: uuid("build_key_id"),
    sandboxVersionId: uuid("sandbox_version_id").references(() => sandboxVersions.id, {
      onDelete: "set null",
    }),
    /**
     * Who hears of the end of the build in Slack: `{kind: "dm", userId}` (the Ratel user who chose
     * it, their email is read at send time) or `{kind: "channel", channelId}`. Null: nobody.
     */
    notify: jsonb("notify").$type<BuildNotify>(),
    /** When the end message was sent or given up: it is sent one time only. */
    notifiedAt: timestamp("notified_at", { withTimezone: true }),
    /** Why no end message was sent. */
    notifyError: text("notify_error").$type<NotifyError>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    /** When the current phase started: each phase has its own time limit. */
    phaseAt: timestamp("phase_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [
    index("sandbox_builds_agent_created_idx").on(t.codeAgentId, t.createdAt),
    // One source build of an agent at a commit while it is not failed (`startSourceBuild`).
    uniqueIndex("sandbox_builds_source_commit_idx")
      .on(t.codeAgentId, t.commitSha)
      .where(sql`${t.kind} = 'source' and ${t.state} <> 'failed'`),
    // The build of a version, for its origin (`sandboxes/adapters/drizzle-version-store.ts`).
    index("sandbox_builds_version_idx")
      .on(t.sandboxVersionId)
      .where(sql`${t.sandboxVersionId} is not null`),
    index("sandbox_builds_open_idx")
      .on(t.state)
      .where(sql`${t.state} in ('waiting_for_traces', 'queued', 'building')`),
  ],
);
