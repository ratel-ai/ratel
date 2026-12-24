import { sql } from "drizzle-orm";
import { fromChDateTime } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { getDb } from "@/lib/platform/db/client";
import { chReleases, chReleaseTraces } from "../clickhouse-reads";
import type { ReleaseRow } from "./timeline";

/**
 * The releases of a project's recent traces (RAT-2206), from the trace summaries' `properties`
 * (`release`, the standard property of `service.version`). Bounded: the newest
 * {@link MAX_READ_TRACES} traces of the window, then at most {@link MAX_RELEASES} releases, newest
 * first. Each release's commit is the most confident `trace_commits` row of its traces, with its
 * repository's name. The releases and their traces come from ClickHouse, the commits from
 * Postgres (RTL-2248).
 */

type Db = Pick<ReturnType<typeof getDb>, "execute">;

export const DEFAULT_RELEASE_DAYS = 30;
export const MAX_READ_TRACES = 50_000;
export const MAX_RELEASES = 20;

const iso = (value: Date | string): string => new Date(value).toISOString();

export async function listReleases(
  projectId: string,
  options: { now?: Date; days?: number } = {},
  db: Db = getDb(),
): Promise<ReleaseRow[]> {
  const now = options.now ?? new Date();
  const since = new Date(now.getTime() - (options.days ?? DEFAULT_RELEASE_DAYS) * 24 * 60 * 60_000);
  const client = await telemetryReadClient();
  const releases = await chReleases(client, projectId, since, now, MAX_READ_TRACES, MAX_RELEASES);
  const traces = await chReleaseTraces(
    client,
    projectId,
    since,
    now,
    MAX_READ_TRACES,
    releases.map((row) => row.release),
  );
  const commits = await releaseCommits(projectId, traces, db);
  return releases.map((row) => ({
    release: row.release,
    firstSeenAt: iso(fromChDateTime(row.first)),
    lastSeenAt: iso(fromChDateTime(row.last)),
    traces: Number(row.traces),
    errors: Number(row.errors),
    costUsd: Number(row.cost_usd ?? 0),
    commit: commits.get(row.release) ?? null,
  }));
}

/**
 * The commit of each release: the most confident `trace_commits` row of its traces (the newest
 * trace first), with its repository's name, from Postgres.
 */
async function releaseCommits(
  projectId: string,
  traces: readonly { traceId: string; release: string; startedAt: Date }[],
  db: Db,
): Promise<Map<string, NonNullable<ReleaseRow["commit"]>>> {
  type Commit = {
    trace_id: string;
    sha: string;
    ref: string | null;
    source: string;
    confidence: number;
    full_name: string;
  };
  const found: Commit[] = [];
  const ids = [...new Set(traces.map((trace) => trace.traceId))];
  for (let i = 0; i < ids.length; i += 5_000) {
    const result = await db.execute(sql`
      select tc.trace_id, tc.sha, tc.ref, tc.source, tc.confidence, pr.full_name
      from trace_commits tc
      join project_repositories pr
        on pr.project_id = tc.project_id and pr.repository_id = tc.repository_id
      where tc.project_id = ${projectId}
        and tc.trace_id in (select jsonb_array_elements_text(${JSON.stringify(ids.slice(i, i + 5_000))}::jsonb))`);
    found.push(
      ...((Array.isArray(result)
        ? result
        : (result as unknown as { rows: Commit[] }).rows) as Commit[]),
    );
  }
  const byTrace = new Map(found.map((row) => [row.trace_id, row]));
  const best = new Map<string, { commit: Commit; at: number }>();
  for (const trace of traces) {
    const commit = byTrace.get(trace.traceId);
    if (!commit) continue;
    const held = best.get(trace.release);
    const at = trace.startedAt.getTime();
    if (
      !held ||
      Number(commit.confidence) > Number(held.commit.confidence) ||
      (Number(commit.confidence) === Number(held.commit.confidence) && at > held.at)
    )
      best.set(trace.release, { commit, at });
  }
  return new Map(
    [...best].map(([release, { commit }]) => [
      release,
      { sha: commit.sha, ref: commit.ref, source: commit.source, repository: commit.full_name },
    ]),
  );
}
