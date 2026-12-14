import type { ClickHouseClient } from "@clickhouse/client";
import { skippedTraceIds } from "@/lib/platform/analysis-filter";
import { type ChSql, ch, param, raw } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";

/** The client of an analysis read, and the condition that keeps it off the traces analysis skips. */
export type AnalysisRead = {
  client: ClickHouseClient;
  /**
   * True for a row whose trace analysis may read, over the column `trace_id` (or `column`); a
   * row with no trace passes.
   * Undefined when the edition skips no trace of the project since `since`.
   */
  analyzed(column?: string): ChSql | undefined;
};

/**
 * The ClickHouse read of an analysis job (ADR-0025). The analysis filter of an edition
 * (`analysis-filter.ts`) names the traces of the project it did not analyze since `since`; the
 * read leaves them out with `analyzed()`. The open-source edition skips none.
 */
export async function analysisReadClient(projectId: string, since: Date): Promise<AnalysisRead> {
  const [client, skipped] = await Promise.all([
    telemetryReadClient(),
    skippedTraceIds(projectId, since),
  ]);
  return {
    client,
    analyzed: (column = "trace_id") =>
      skipped.length === 0
        ? undefined
        : ch`(${columnOf(column)} IS NULL OR ${columnOf(column)} NOT IN ${param([...skipped], "Array(String)")})`,
  };
}

function columnOf(column: string): ChSql {
  if (!/^[a-z_][a-z0-9_.]*$/i.test(column)) throw new Error(`not a column: ${column}`);
  return raw(column);
}
