import { analysisReadClient } from "@/lib/platform/clickhouse/analyzed";
import { and, ch, chRows } from "@/lib/platform/clickhouse/read-sql";
import type { WindowDays } from "@/lib/readings/trace-signals/view";

/**
 * How many of the window's tool calls were inferred from span shape
 * (`ratel.tool.inferred`, set by an importer that infers them) rather than recorded
 * as tool calls. One statement over the project's spans in ClickHouse.
 */

export interface InferredToolShare {
  /** Tool spans (`execute_tool`) that started in the window. */
  toolSpans: number;
  /** Those marked inferred. */
  inferred: number;
}

const DAY_MS = 24 * 60 * 60_000;

export async function loadInferredToolShare(
  projectId: string,
  options: { now: Date; windowDays: WindowDays },
): Promise<InferredToolShare> {
  const sinceAt = new Date(options.now.getTime() - options.windowDays * DAY_MS);
  const read = await analysisReadClient(projectId, sinceAt);
  const [row] = await chRows<{ tool_spans: number; inferred: number }>(
    read.client,
    ch`SELECT count() AS tool_spans,
        countIf(attributes['ratel.tool.inferred'] = 'true') AS inferred
      FROM spans FINAL
      WHERE ${and(
        ch`project_id = ${projectId} AND started_at >= ${sinceAt} AND operation_name = 'execute_tool'`,
        read.analyzed(),
      )}`,
  );
  return { toolSpans: Number(row?.tool_spans ?? 0), inferred: Number(row?.inferred ?? 0) };
}

/** The reading's tool calls are mostly inferred: the page says so. */
export function toolCallsInferred(share: InferredToolShare | null): boolean {
  return share !== null && share.inferred > 0 && share.inferred * 2 >= share.toolSpans;
}
