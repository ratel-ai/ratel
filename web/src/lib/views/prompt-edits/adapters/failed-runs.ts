import type { ClickHouseClient } from "@clickhouse/client";
import { ch, chRows, fromChDateTime } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import type { FailedRun } from "../domain/active";
import type { FailedRunsReader } from "../ports";

/**
 * The failed runs of a project from the `spans` table (ADR-0025), for the prompt edits
 * (RTL-2303): each trace of the window with a failed span, its first agent, each prompt it read
 * (one `ratel.prompt.read` span of the SDK per read, ratel-sdk #101: `ratel.prompt.name`,
 * `ratel.prompt.version` and `ratel.prompt.source`, read together per span), each version ingest
 * matched by a span's system text (`ratel.prompt.inferred_*`, ADR-0030, also per span) and the
 * first failed span's error. Newest first.
 */

/** A span's three prompt attributes, kept together: `[name, version, source or candidate]`. */
type SpanTuple = [string, string, string];

type Row = {
  trace_id: string;
  at: string;
  agent_key: string | null;
  /**
   * One tuple per `ratel.prompt.read` span (or any span with `ratel.prompt.name`), at most 20 (a
   * literal in the query: an aggregate's parameter cannot be a query parameter).
   */
  prompt_reads: SpanTuple[];
  /** One tuple per span that ingest matched by its system text. */
  inferred_matches: SpanTuple[];
  error: string;
};

export function clickHouseFailedRuns(
  client: () => Promise<ClickHouseClient> = telemetryReadClient,
): FailedRunsReader {
  return {
    async failedRuns(projectId, since, limit) {
      const rows = await chRows<Row>(
        await client(),
        ch`SELECT trace_id,
            toString(min(started_at)) AS at,
            argMinIf(agent_key, started_at, agent_key IS NOT NULL) AS agent_key,
            groupUniqArrayIf(20)(
              tuple(
                attributes['ratel.prompt.name'],
                attributes['ratel.prompt.version'],
                attributes['ratel.prompt.source']
              ),
              mapContains(attributes, 'ratel.prompt.name')
            ) AS prompt_reads,
            groupUniqArrayIf(20)(
              tuple(
                attributes['ratel.prompt.inferred_name'],
                attributes['ratel.prompt.inferred_version'],
                attributes['ratel.prompt.inferred_candidate']
              ),
              mapContains(attributes, 'ratel.prompt.inferred_name')
            ) AS inferred_matches,
            argMinIf(
              coalesce(
                nullIf(attributes['error.message'], ''),
                nullIf(attributes['exception.message'], ''),
                nullIf(attributes['error.type'], ''),
                name
              ),
              started_at,
              status_code = 2
            ) AS error
          FROM spans FINAL
          WHERE project_id = ${projectId} AND started_at >= ${since}
          GROUP BY trace_id
          HAVING countIf(status_code = 2) > 0
          ORDER BY at DESC
          LIMIT ${limit}`,
      );
      return rows.map(toFailedRun);
    },
  };
}

export function toFailedRun(row: Row): FailedRun {
  return {
    traceId: row.trace_id,
    at: fromChDateTime(row.at),
    agentKey: row.agent_key || null,
    prompts: (row.prompt_reads ?? [])
      .filter(([name]) => name)
      .map(([name, version, source]) => ({
        name,
        version: positive(version),
        source: source || null,
      })),
    matched: (row.inferred_matches ?? [])
      .filter(([name]) => name)
      .map(([name, version, candidate]) => ({
        name,
        version: positive(version),
        candidateId: candidate || null,
      })),
    error: row.error ?? "",
  };
}

function positive(text: string): number | null {
  const value = Number.parseInt(text, 10);
  return Number.isInteger(value) && value > 0 ? value : null;
}
