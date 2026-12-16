import type { ClickHouseClient } from "@clickhouse/client";
import { ch, chRows, fromChDateTime } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import type { FailedRun } from "../domain/active";
import type { FailedRunsReader } from "../ports";

/**
 * The failed runs of a project from the `spans` table (ADR-0025), for the prompt edits
 * (RTL-2303): each trace of the window with a failed span, its first agent, the prompt its spans
 * name (`ratel.prompt.name`, `ratel.prompt.version`, `ratel.prompt.source`, when the SDK set
 * them), the version ingest matched by its system text (`ratel.prompt.inferred_*`, ADR-0030) and
 * the first failed span's error. Newest first.
 */

type Row = {
  trace_id: string;
  at: string;
  agent_key: string | null;
  prompt_name: string;
  prompt_version: string;
  prompt_source: string;
  inferred_name: string;
  inferred_version: string;
  inferred_candidate: string;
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
            anyIf(attributes['ratel.prompt.name'], mapContains(attributes, 'ratel.prompt.name')) AS prompt_name,
            anyIf(attributes['ratel.prompt.version'], mapContains(attributes, 'ratel.prompt.version')) AS prompt_version,
            anyIf(attributes['ratel.prompt.source'], mapContains(attributes, 'ratel.prompt.source')) AS prompt_source,
            argMinIf(
              tuple(
                attributes['ratel.prompt.inferred_name'],
                attributes['ratel.prompt.inferred_version'],
                attributes['ratel.prompt.inferred_candidate']
              ),
              started_at,
              mapContains(attributes, 'ratel.prompt.inferred_name')
            ) AS inferred,
            inferred.1 AS inferred_name,
            inferred.2 AS inferred_version,
            inferred.3 AS inferred_candidate,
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
  const version = Number.parseInt(row.prompt_version, 10);
  return {
    traceId: row.trace_id,
    at: fromChDateTime(row.at),
    agentKey: row.agent_key || null,
    prompt: row.prompt_name
      ? {
          name: row.prompt_name,
          version: Number.isInteger(version) && version > 0 ? version : null,
          source: row.prompt_source || null,
        }
      : null,
    matched: row.inferred_name
      ? {
          name: row.inferred_name,
          version: positive(row.inferred_version),
          candidateId: row.inferred_candidate || null,
        }
      : null,
    error: row.error ?? "",
  };
}

function positive(text: string): number | null {
  const value = Number.parseInt(text, 10);
  return Number.isInteger(value) && value > 0 ? value : null;
}
