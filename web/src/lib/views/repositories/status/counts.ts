import { and, desc, eq, inArray } from "drizzle-orm";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { getDb } from "@/lib/platform/db/client";
import { evalDefinitions } from "@/lib/views/evals/schema";
import { pullRequestChecks } from "../before-after/schema";
import { chTracesOfKeys, chTraceVersion, pageThrough } from "../clickhouse-reads";
import { githubEvents } from "../events/schema";
import { traceCommits } from "../links/schema";

/**
 * The counts of the status checklist of one linked repository (RAT-2205). Each read is bounded:
 * the traces of 7 days of the linked agent keys (from ClickHouse, at most
 * {@link MAX_COUNTED_TRACES}, newest first), the newest GitHub event and pull request check of the
 * repository, and whether the project has an eval.
 */

/** The counts of one repository, as `repositoryStatusCounts` reads them. */
export type RepositoryCounts = {
  /** Traces of the last 7 days that carry a linked agent key, up to the read's cap. */
  traces: number;
  /** The cap was reached: `traces` is a floor. */
  capped: boolean;
  /** How many of those traces have a commit, by `trace_commits.source`. */
  withCommit: Record<string, number>;
  /**
   * The newest of those traces with no commit, and the `service.version` its root span sends (null
   * for none): what tells a versioned service or app (shapes B, D) from an unversioned one (C).
   * Null when every trace has a commit.
   */
  uncommitted: { version: string | null } | null;
  /** The repository's newest GitHub event. */
  lastEvent: { type: string; at: string } | null;
  /** 1 when the project has an eval, else 0. */
  evals: number;
  /** The repository's newest pull request check. */
  latestCheck: {
    pullRequest: number;
    headSha: string;
    state: string;
    reason: string | null;
  } | null;
};

type Db = Pick<ReturnType<typeof getDb>, "select">;

const TRACE_WINDOW_MS = 7 * 24 * 60 * 60_000;
/** The most traces one count reads; past it, the line says "10,000+". */
export const MAX_COUNTED_TRACES = 10_000;

export async function repositoryStatusCounts(
  input: { projectId: string; repositoryId: number; agentKeys: readonly string[]; now?: Date },
  db: Db = getDb(),
): Promise<RepositoryCounts> {
  const { projectId, repositoryId } = input;
  const since = new Date((input.now ?? new Date()).getTime() - TRACE_WINDOW_MS);
  const [traces, lastEvent, evals, latestCheck] = await Promise.all([
    countTraces(db, projectId, [...new Set(input.agentKeys)], since),
    db
      .select({ type: githubEvents.type, at: githubEvents.occurredAt })
      .from(githubEvents)
      .where(
        and(eq(githubEvents.projectId, projectId), eq(githubEvents.repositoryId, repositoryId)),
      )
      .orderBy(desc(githubEvents.occurredAt))
      .limit(1),
    db
      .select({ id: evalDefinitions.id })
      .from(evalDefinitions)
      .where(eq(evalDefinitions.projectId, projectId))
      .limit(1),
    db
      .select({
        pullRequest: pullRequestChecks.pullRequest,
        headSha: pullRequestChecks.headSha,
        state: pullRequestChecks.state,
        reason: pullRequestChecks.reason,
      })
      .from(pullRequestChecks)
      .where(
        and(
          eq(pullRequestChecks.projectId, projectId),
          eq(pullRequestChecks.repositoryId, repositoryId),
        ),
      )
      .orderBy(desc(pullRequestChecks.createdAt))
      .limit(1),
  ]);
  const event = lastEvent[0];
  return {
    ...traces,
    lastEvent: event ? { type: event.type, at: event.at.toISOString() } : null,
    evals: evals.length,
    latestCheck: latestCheck[0] ?? null,
  };
}

/** The traces of the keys since `since`, how many have a commit by source, and the newest without. */
async function countTraces(
  db: Db,
  projectId: string,
  keys: string[],
  since: Date,
): Promise<Pick<RepositoryCounts, "traces" | "capped" | "withCommit" | "uncommitted">> {
  if (keys.length === 0) return { traces: 0, capped: false, withCommit: {}, uncommitted: null };
  const client = await telemetryReadClient();
  // The traces from ClickHouse, their commits from Postgres.
  const sourcesOf = async (ids: string[]) =>
    new Map(
      (ids.length
        ? await db
            .select({ traceId: traceCommits.traceId, source: traceCommits.source })
            .from(traceCommits)
            .where(and(eq(traceCommits.projectId, projectId), inArray(traceCommits.traceId, ids)))
        : []
      ).map((row) => [row.traceId, row.source]),
    );
  const recent: string[] = [];
  for (let offset = 0; recent.length < MAX_COUNTED_TRACES; offset += 5_000) {
    const page = await chTracesOfKeys(client, projectId, keys, since, offset, 5_000);
    recent.push(...page.map((row) => row.traceId));
    if (page.length < 5_000) break;
  }
  const counted = recent.slice(0, MAX_COUNTED_TRACES);
  const withCommit: Record<string, number> = {};
  for (let i = 0; i < counted.length; i += 5_000) {
    for (const source of (await sourcesOf(counted.slice(i, i + 5_000))).values())
      withCommit[source] = (withCommit[source] ?? 0) + 1;
  }
  const [newest] = await pageThrough(
    (offset, size) => chTracesOfKeys(client, projectId, keys, since, offset, size),
    async (page) => {
      const sources = await sourcesOf(page.map((row) => row.traceId));
      return page.filter((row) => !sources.has(row.traceId));
    },
    1,
  );
  const version = newest ? await chTraceVersion(client, projectId, newest.traceId) : null;
  return {
    traces: counted.length,
    capped: counted.length >= MAX_COUNTED_TRACES,
    withCommit,
    uncommitted: newest ? { version: version?.trim() || null } : null,
  };
}
