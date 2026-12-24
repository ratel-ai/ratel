import type { ClickHouseClient } from "@clickhouse/client";
import { and, desc, eq, inArray, isNotNull, isNull, lte, ne, sql } from "drizzle-orm";
import { fromChDateTime } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { getDb } from "@/lib/platform/db/client";
import {
  chAgentKeyProfiles,
  chKeyRelations,
  chPendingTraces,
  chUnversionedTraces,
  chVersionedTraces,
  pageThrough,
} from "../clickhouse-reads";
import type { KeyRelation } from "../code-agents/domain/key-anchors";
import { codeAgents } from "../code-agents/schema";
import { githubEvents } from "../events/schema";
import { projectRepositories, repositoryCommits } from "../schema";
import type { LinkAgentsDeps } from "./link-agents";
import { codeAgentLinkConflicts, codeAgentLinks, traceCommits } from "./schema";
import type {
  LinkedRepository,
  PendingTrace,
  TraceCommitDeps,
  UnattributedTrace,
  VersionedTrace,
} from "./trace-commits";

type Db = Pick<
  ReturnType<typeof getDb>,
  "select" | "insert" | "selectDistinct" | "delete" | "execute"
>;

/** The most agent keys one scoring reads. */
const MAX_AGENT_KEYS = 200;
/** The most deployments, and the most pushes, one inference reads per repository. */
const MAX_COMMIT_EVENTS = 200;

/** The sources that `insert` replaces, weakest first (`schema.ts`); `manual` is not one. */
const SOURCE_STRENGTH = sql.raw(`'{inferred,deployment,release_tag,attribute}'`);

/** The commit of one trace, with the repository it belongs to when Ratel knows it. */
export type TraceCommit = {
  sha: string;
  source: string;
  confidence: number;
  /** `owner/name` of the linked repository, or null. */
  repository: string | null;
  /** The tag that named the commit (source `release_tag`), or null. */
  ref: string | null;
};

/** The Postgres side of {@link TraceCommitDeps}, without the GitHub reads and the clock. */
export function traceCommitStore(
  db: Db = getDb(),
): Omit<TraceCommitDeps, "tags" | "commit" | "now"> {
  return {
    async projectsWithLinks() {
      const rows = await db
        .selectDistinct({ projectId: projectRepositories.projectId })
        .from(projectRepositories);
      return rows.map((row) => row.projectId);
    },

    async pendingTraces(projectId, since, limit): Promise<PendingTrace[]> {
      const client = await telemetryReadClient();
      return pageThrough(
        (offset, size) => chPendingTraces(client, projectId, since, offset, size),
        (rows) => withWeakCommit(db, projectId, rows, ["inferred", "deployment", "release_tag"]),
        limit,
      );
    },

    async versionedTraces(projectId, since, limit): Promise<VersionedTrace[]> {
      const client = await telemetryReadClient();
      const rows = await pageThrough(
        (offset, size) => chVersionedTraces(client, projectId, since, offset, size),
        (page) => withWeakCommit(db, projectId, page, ["inferred", "deployment"]),
        limit,
      );
      return rows.map((row) => ({
        traceId: row.traceId,
        version: row.version,
        services: [row.service, row.namespace].filter((name): name is string => Boolean(name)),
        agents: row.agents,
      }));
    },

    async linkedRepositories(projectId): Promise<LinkedRepository[]> {
      const repositories = await db
        .select({
          repositoryId: projectRepositories.repositoryId,
          installationId: sql<number>`${projectRepositories.installationId}`,
          fullName: projectRepositories.fullName,
        })
        .from(projectRepositories)
        .where(
          and(
            eq(projectRepositories.projectId, projectId),
            isNotNull(projectRepositories.installationId),
          ),
        )
        .orderBy(projectRepositories.repositoryId);
      if (repositories.length === 0) return [];
      const links = await db
        .select({ repositoryId: codeAgents.repositoryId, agentKey: codeAgentLinks.agentKey })
        .from(codeAgentLinks)
        .innerJoin(codeAgents, eq(codeAgents.id, codeAgentLinks.codeAgentId))
        .where(eq(codeAgentLinks.projectId, projectId));
      return repositories.map((repository) => ({
        ...repository,
        installationId: Number(repository.installationId),
        agentKeys: links
          .filter((link) => link.repositoryId === repository.repositoryId)
          .map((link) => link.agentKey),
      }));
    },

    async unattributedTraces(projectId, since, limit): Promise<UnattributedTrace[]> {
      return chUnattributedTraces(await telemetryReadClient(), db, projectId, since, limit);
    },

    async commitEvents(projectId, repositoryId, until) {
      const ofRepository = and(
        eq(githubEvents.projectId, projectId),
        eq(githubEvents.repositoryId, repositoryId),
        lte(githubEvents.occurredAt, until),
        isNotNull(githubEvents.sha),
      );
      const deployments = await db
        .select({
          sha: sql<string>`${githubEvents.sha}`,
          environment: githubEvents.environment,
          occurredAt: githubEvents.occurredAt,
          onDefaultBranch: sql<boolean>`coalesce(${githubEvents.branch} = ${projectRepositories.defaultBranch}, false)`,
        })
        .from(githubEvents)
        .innerJoin(
          projectRepositories,
          and(
            eq(projectRepositories.projectId, githubEvents.projectId),
            eq(projectRepositories.repositoryId, githubEvents.repositoryId),
          ),
        )
        .where(
          and(
            ofRepository,
            eq(githubEvents.type, "deployment_status"),
            eq(githubEvents.conclusion, "success"),
          ),
        )
        .orderBy(desc(githubEvents.occurredAt))
        .limit(MAX_COMMIT_EVENTS);
      const pushes = await db
        .select({ sha: sql<string>`${githubEvents.sha}`, occurredAt: githubEvents.occurredAt })
        .from(githubEvents)
        .innerJoin(
          projectRepositories,
          and(
            eq(projectRepositories.projectId, githubEvents.projectId),
            eq(projectRepositories.repositoryId, githubEvents.repositoryId),
          ),
        )
        .where(
          and(
            ofRepository,
            eq(githubEvents.type, "push"),
            eq(githubEvents.branch, projectRepositories.defaultBranch),
          ),
        )
        .orderBy(desc(githubEvents.occurredAt))
        .limit(MAX_COMMIT_EVENTS);
      return { deployments, pushes };
    },

    async repositoryOf(projectId, sha) {
      const [match] = await db
        .select({ repositoryId: repositoryCommits.repositoryId })
        .from(repositoryCommits)
        .where(
          and(
            eq(repositoryCommits.projectId, projectId),
            sql`${repositoryCommits.sha} like ${`${sha}%`}`,
          ),
        )
        .limit(1);
      if (match) return match.repositoryId;
      // A project that links one repository: the commit is that repository's.
      const links = await db
        .select({ repositoryId: projectRepositories.repositoryId })
        .from(projectRepositories)
        .where(eq(projectRepositories.projectId, projectId))
        .limit(2);
      return links.length === 1 ? links[0].repositoryId : null;
    },

    async insert(rows, now) {
      if (rows.length === 0) return 0;
      const written = await db
        .insert(traceCommits)
        .values(rows.map((row) => ({ ...row, decidedAt: now })))
        .onConflictDoUpdate({
          target: [traceCommits.projectId, traceCommits.traceId],
          set: {
            sha: sql`excluded.sha`,
            source: sql`excluded.source`,
            confidence: sql`excluded.confidence`,
            repositoryId: sql`excluded.repository_id`,
            ref: sql`excluded.ref`,
            decidedAt: sql`excluded.decided_at`,
          },
          // Only a stronger source replaces. `manual` has no place in the order: never replaced.
          setWhere: sql`array_position(${SOURCE_STRENGTH}::text[], excluded.source)
            > array_position(${SOURCE_STRENGTH}::text[], ${traceCommits.source})`,
        })
        .returning({ traceId: traceCommits.traceId });
      return written.length;
    },
  };
}

/**
 * The rows of `rows` (ClickHouse traces) with no recorded commit, or one of a `weaker` source: the
 * Postgres half of the `trace_commits` join.
 */
async function withWeakCommit<T extends { traceId: string }>(
  db: Db,
  projectId: string,
  rows: T[],
  weaker: readonly string[],
): Promise<T[]> {
  const ids = [...new Set(rows.map((row) => row.traceId))];
  const stored = ids.length
    ? await db
        .select({ traceId: traceCommits.traceId, source: traceCommits.source })
        .from(traceCommits)
        .where(and(eq(traceCommits.projectId, projectId), inArray(traceCommits.traceId, ids)))
    : [];
  const sourceOf = new Map(stored.map((row) => [row.traceId, row.source]));
  return rows.filter((row) => {
    const source = sourceOf.get(row.traceId);
    return source === undefined || weaker.includes(source);
  });
}

/**
 * `unattributedTraces` with the traces in ClickHouse: the linked agent keys from Postgres, the
 * changed traces of those keys with no release from ClickHouse, then (in Postgres) one row per
 * trace and linked code agent with no recorded commit and an event `inferCommit` can use.
 */
async function chUnattributedTraces(
  client: ClickHouseClient,
  db: Db,
  projectId: string,
  since: Date,
  limit: number,
): Promise<UnattributedTrace[]> {
  const links = await db
    .select({
      agentKey: codeAgentLinks.agentKey,
      codeAgentId: codeAgents.id,
      repositoryId: codeAgents.repositoryId,
      defaultBranch: projectRepositories.defaultBranch,
    })
    .from(codeAgentLinks)
    .innerJoin(codeAgents, eq(codeAgents.id, codeAgentLinks.codeAgentId))
    .innerJoin(
      projectRepositories,
      and(
        eq(projectRepositories.projectId, codeAgents.projectId),
        eq(projectRepositories.repositoryId, codeAgents.repositoryId),
      ),
    )
    .where(eq(codeAgentLinks.projectId, projectId))
    .orderBy(codeAgents.id);
  if (links.length === 0) return [];
  type Candidate = UnattributedTrace & { started: string; defaultBranch: string };
  const rows = await pageThrough<Candidate>(
    async (offset, size) => {
      const traces = await chUnversionedTraces(
        client,
        projectId,
        since,
        [...new Set(links.map((link) => link.agentKey))],
        offset,
        size,
      );
      return traces.flatMap((trace) =>
        links
          .filter((link) => trace.agents.includes(link.agentKey))
          .map((link) => ({
            traceId: trace.traceId,
            started: trace.started,
            startedAt: fromChDateTime(trace.started),
            environment: trace.environment,
            repositoryId: link.repositoryId,
            defaultBranch: link.defaultBranch,
          })),
      );
    },
    async (candidates) => {
      const kept = await db.execute<{ i: number }>(sql`
        select c.i from jsonb_to_recordset(${JSON.stringify(
          candidates.map((candidate, i) => ({
            i,
            trace_id: candidate.traceId,
            started_at: `${candidate.started}+00`,
            environment: candidate.environment,
            repository_id: candidate.repositoryId,
            default_branch: candidate.defaultBranch,
          })),
        )}::jsonb) as c (i int, trace_id text, started_at timestamptz, environment text,
          repository_id bigint, default_branch text)
        where not exists (
            select 1 from ${traceCommits} tc
            where tc.project_id = ${projectId} and tc.trace_id = c.trace_id
          )
          and exists (
            select 1 from ${githubEvents} e
            where e.project_id = ${projectId}
              and e.repository_id = c.repository_id
              and e.sha is not null
              and e.occurred_at <= c.started_at
              and (
                (e.type = 'push' and e.branch = c.default_branch)
                or (
                  e.type = 'deployment_status' and e.conclusion = 'success'
                  and case
                    when nullif(trim(c.environment), '') is null
                      then e.branch = c.default_branch
                    else nullif(trim(e.environment), '') is null
                      or lower(trim(e.environment)) = lower(trim(c.environment))
                  end
                )
              )
          )`);
      const keep = new Set(kept.rows.map((row) => Number(row.i)));
      return candidates.filter((_, i) => keep.has(i));
    },
    limit,
  );
  const seen = new Set<string>();
  return rows
    .filter((row) => !seen.has(row.traceId) && seen.add(row.traceId))
    .map(({ traceId, startedAt, environment, repositoryId }) => ({
      traceId,
      startedAt,
      environment,
      repositoryId,
    }));
}

/** The commit of a trace, or null when none is recorded. */
export async function traceCommitOf(
  projectId: string,
  traceId: string,
  db: Db = getDb(),
): Promise<TraceCommit | null> {
  const [row] = await db
    .select({
      sha: traceCommits.sha,
      source: traceCommits.source,
      confidence: traceCommits.confidence,
      repository: projectRepositories.fullName,
      ref: traceCommits.ref,
    })
    .from(traceCommits)
    .leftJoin(
      projectRepositories,
      and(
        eq(projectRepositories.projectId, traceCommits.projectId),
        eq(projectRepositories.repositoryId, traceCommits.repositoryId),
      ),
    )
    .where(and(eq(traceCommits.projectId, projectId), eq(traceCommits.traceId, traceId)))
    .limit(1);
  return row ?? null;
}

/** The Postgres side of {@link LinkAgentsDeps}, without the clock. */
export function codeAgentLinkStore(db: Db = getDb()): Omit<LinkAgentsDeps, "now"> & {
  projectsWithUnlinked(): Promise<string[]>;
  keyRelations(projectId: string, since: Date): Promise<KeyRelation[]>;
} {
  return {
    async agents(projectId) {
      const rows = await db
        .select({
          id: codeAgents.id,
          name: codeAgents.name,
          folder: codeAgents.folder,
          agentKey: codeAgents.agentKey,
          entryPoint: codeAgents.entryPoint,
          repository: projectRepositories.fullName,
          framework: codeAgents.framework,
          model: codeAgents.model,
          tools: codeAgents.tools,
          prompts: codeAgents.prompts,
        })
        .from(codeAgents)
        .leftJoin(
          projectRepositories,
          and(
            eq(projectRepositories.projectId, codeAgents.projectId),
            eq(projectRepositories.repositoryId, codeAgents.repositoryId),
          ),
        )
        .where(and(eq(codeAgents.projectId, projectId), ne(codeAgents.status, "missing")));
      return rows.map((row) => ({
        ...row,
        tools: row.tools.map((tool) => tool.name),
        prompts: row.prompts.map((prompt) => prompt.text),
      }));
    },

    async agentKeys(projectId, since) {
      // Prompts are long: only the last day's count, the rest reads 7 days.
      const promptSince = new Date(Math.max(since.getTime(), Date.now() - 24 * 60 * 60_000));
      return chAgentKeyProfiles(
        await telemetryReadClient(),
        projectId,
        since,
        promptSince,
        MAX_AGENT_KEYS,
      );
    },

    /** The agent keys of the spans since `since` and the keys they run under: no prompts or tools. */
    keyRelations: async (projectId, since) =>
      chKeyRelations(await telemetryReadClient(), projectId, since, MAX_AGENT_KEYS),

    links: (projectId) =>
      db
        .select({
          codeAgentId: codeAgentLinks.codeAgentId,
          agentKey: codeAgentLinks.agentKey,
          source: codeAgentLinks.source,
        })
        .from(codeAgentLinks)
        .where(eq(codeAgentLinks.projectId, projectId)),

    async save(projectId, { links, unlinked }, now) {
      // One code agent per key: a key the scoring gives to another agent leaves its old one.
      for (const link of links) {
        await db
          .delete(codeAgentLinks)
          .where(
            and(
              eq(codeAgentLinks.projectId, projectId),
              eq(codeAgentLinks.agentKey, link.agentKey),
              ne(codeAgentLinks.codeAgentId, link.codeAgentId),
              ne(codeAgentLinks.source, "manual"),
            ),
          );
      }
      for (const link of links) {
        const values = {
          agentKey: link.agentKey,
          source: link.source,
          confidence: link.score,
          reasons: link.reasons,
          subAgents: link.subAgents,
          decidedAt: now,
        };
        await db
          .insert(codeAgentLinks)
          .values({ codeAgentId: link.codeAgentId, projectId, ...values })
          .onConflictDoUpdate({
            target: codeAgentLinks.codeAgentId,
            set: values,
            setWhere: ne(codeAgentLinks.source, "manual"),
          });
      }
      // Why the others have none: this run's answer replaces the last one.
      await db
        .delete(codeAgentLinkConflicts)
        .where(eq(codeAgentLinkConflicts.projectId, projectId));
      if (unlinked.length > 0) {
        await db.insert(codeAgentLinkConflicts).values(
          unlinked.map((u) => ({
            codeAgentId: u.codeAgentId,
            projectId,
            kind: u.kind,
            text: u.text,
            candidates: u.candidates,
            decidedAt: now,
          })),
        );
      }
    },

    async projectsWithUnlinked() {
      const rows = await db
        .selectDistinct({ projectId: codeAgents.projectId })
        .from(codeAgents)
        .leftJoin(codeAgentLinks, eq(codeAgentLinks.codeAgentId, codeAgents.id))
        .where(and(isNull(codeAgentLinks.codeAgentId), ne(codeAgents.status, "missing")));
      return rows.map((row) => row.projectId);
    },
  };
}
