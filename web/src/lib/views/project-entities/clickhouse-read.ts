import type { ClickHouseClient } from "@clickhouse/client";

/**
 * What the ClickHouse reads of the agents and the MCP servers share (RTL-17, RTL-18): the query
 * settings, the parameters of a window and a merge, and one read.
 */

/**
 * The settings of each read: a limit, `FINAL` merged per partition, and no `WHERE` moved before
 * `FINAL`, so only an explicit `PREWHERE` filters rows before it (see `clickhouse-activity.ts`).
 */
export const READ_SETTINGS = {
  max_execution_time: 10,
  do_not_merge_across_partitions_select_final: 1,
  optimize_move_to_prewhere_if_final: 0,
} as const;

/** A key column read through the merges: `transform` maps each source key to its target. */
export function mergedKey(column: string): string {
  return `transform(assumeNotNull(${column}), {mergeFrom:Array(String)}, {mergeTo:Array(String)}, assumeNotNull(${column}))`;
}

/** The merge parameters of {@link mergedKey}. */
export function mergeParams(merges: ReadonlyMap<string, string>): Record<string, string[]> {
  return { mergeFrom: [...merges.keys()], mergeTo: [...merges.values()] };
}

/** The rows of one query, as JSON objects. `settings` add to {@link READ_SETTINGS}. */
export async function readRows<T>(
  client: ClickHouseClient,
  query: string,
  params: Record<string, unknown>,
  settings: Record<string, number | string> = {},
): Promise<T[]> {
  const result = await client.query({
    query,
    query_params: params,
    format: "JSONEachRow",
    clickhouse_settings: { ...READ_SETTINGS, ...settings },
  });
  return (await result.json()) as T[];
}

/** A time as a ClickHouse `DateTime64(6, 'UTC')` parameter. */
export function chTime(at: Date): string {
  return at.toISOString().replace("T", " ").replace("Z", "");
}
