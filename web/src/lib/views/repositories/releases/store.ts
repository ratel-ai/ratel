import { sql } from "drizzle-orm";
import { getDb } from "@/lib/platform/db/client";
import type { ReleaseRow } from "./timeline";

/**
 * The releases of a project's recent traces (RAT-2206), from `otel_trace_summaries.properties`
 * (`release`, the standard property of `service.version`). Bounded: the newest
 * {@link MAX_READ_TRACES} traces of the window, on the (project, started_at) index, then at most
 * {@link MAX_RELEASES} releases, newest first. Each release's commit is the most confident
 * `trace_commits` row of its traces, with its repository's name.
 */

type Db = Pick<ReturnType<typeof getDb>, "execute">;

export const DEFAULT_RELEASE_DAYS = 30;
export const MAX_READ_TRACES = 50_000;
export const MAX_RELEASES = 20;

type Row = {
  release: string;
  first_seen_at: Date | string;
  last_seen_at: Date | string;
  traces: number | string;
  errors: number | string;
  cost_usd: number | string | null;
  sha: string | null;
  ref: string | null;
  source: string | null;
  full_name: string | null;
};

const iso = (value: Date | string): string => new Date(value).toISOString();

export async function listReleases(
  projectId: string,
  options: { now?: Date; days?: number } = {},
  db: Db = getDb(),
): Promise<ReleaseRow[]> {
  const now = options.now ?? new Date();
  const since = new Date(now.getTime() - (options.days ?? DEFAULT_RELEASE_DAYS) * 24 * 60 * 60_000);
  const result = await db.execute(sql`
    with recent as (
      select s.trace_id, s.started_at, s.has_error, s.cost_usd, s.properties ->> 'release' as release
      from otel_trace_summaries s
      where s.project_id = ${projectId}
        and s.started_at >= ${since.toISOString()}::timestamptz
        and s.started_at <= ${now.toISOString()}::timestamptz
        and nullif(btrim(s.properties ->> 'release'), '') is not null
      order by s.started_at desc
      limit ${MAX_READ_TRACES}
    ),
    releases as (
      select release, min(started_at) as first_seen_at, max(started_at) as last_seen_at,
        count(*) as traces, count(*) filter (where has_error) as errors, coalesce(sum(cost_usd), 0) as cost_usd
      from recent
      group by release
      order by min(started_at) desc
      limit ${MAX_RELEASES}
    ),
    commits as (
      select distinct on (r.release) r.release, tc.sha, tc.ref, tc.source, pr.full_name
      from recent r
      join trace_commits tc on tc.project_id = ${projectId} and tc.trace_id = r.trace_id
      join project_repositories pr
        on pr.project_id = tc.project_id and pr.repository_id = tc.repository_id
      where r.release in (select release from releases)
      order by r.release, tc.confidence desc, r.started_at desc
    )
    select rel.release, rel.first_seen_at, rel.last_seen_at, rel.traces, rel.errors, rel.cost_usd,
      c.sha, c.ref, c.source, c.full_name
    from releases rel
    left join commits c on c.release = rel.release
    order by rel.first_seen_at desc
  `);
  const rows = (
    Array.isArray(result) ? result : (result as unknown as { rows: Row[] }).rows
  ) as Row[];
  return rows.map((row) => ({
    release: row.release,
    firstSeenAt: iso(row.first_seen_at),
    lastSeenAt: iso(row.last_seen_at),
    traces: Number(row.traces),
    errors: Number(row.errors),
    costUsd: Number(row.cost_usd ?? 0),
    commit:
      row.sha && row.full_name && row.source
        ? { sha: row.sha, ref: row.ref, source: row.source, repository: row.full_name }
        : null,
  }));
}
