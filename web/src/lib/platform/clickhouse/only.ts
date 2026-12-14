import type { ClickHouseClient, ClickHouseSettings } from "@clickhouse/client";
import { getConfig } from "@/config";
import { clickHouse } from "@/lib/platform/clickhouse/client";
import { quoteIdentifier } from "@/lib/platform/clickhouse/migrate";
import { clickHouseMigrated } from "@/lib/platform/clickhouse/readiness-state";
import { getLogger } from "@/lib/platform/logger";

/**
 * ClickHouse as the only store of the trace data (`telemetry.clickhouse.only`, `CLICKHOUSE_ONLY`).
 * With the setting on, the tables of {@link ONLY_TABLES} get no Postgres row: a write site
 * builds the ClickHouse row from the values it holds (each table's builder, next to its reader)
 * and writes it with {@link insertOnlyRows}. The other copied tables keep the dual write.
 *
 * Rules (decision only-failure-rules):
 * - The version of a row is {@link writeVersion}: this process's wall clock, in microseconds.
 * - A failed write is tried three times, then logged, counted in `telemetry_write_failures`, and
 *   thrown: the batch fails and the queue tries it again. A write never fails silently.
 * - A duplicate is dropped by the sorting key of the table, or before the write by
 *   {@link storedClickHouseKeys}, the place of Postgres's `ON CONFLICT DO NOTHING`.
 */

const logger = getLogger("clickhouse-only");

/**
 * The ClickHouse tables whose Postgres source the setting leaves empty, and that source. Trace
 * events and their hits joined in RTL-2269; `tool_calls` goes with them, as its source is
 * `trace_events`.
 */
export const ONLY_TABLES = {
  spans: "otel_spans",
  logs: "otel_logs",
  traces: "otel_trace_summaries",
  scores: "trace_scores",
  trace_events: "trace_events",
  trace_event_hits: "trace_event_hits",
  tool_calls: "trace_events",
} as const;
export type OnlyTable = keyof typeof ONLY_TABLES;

export function isOnlyTable(table: string): table is OnlyTable {
  return Object.hasOwn(ONLY_TABLES, table);
}

/** Whether ClickHouse is the only store of the four tables. Needs a URL (`config.ts` checks). */
export function clickHouseOnly(): boolean {
  return getConfig().telemetry.clickhouse.only === true;
}

let lastVersion = 0;

/**
 * The version of a row written now: the wall clock in microseconds, strictly increasing in this
 * process, so two writes of one row in one process never tie. Processes agree to the precision of
 * their clocks (NTP), far below the 2 minutes the agent run rollup leaves (`BUILD_LAG_MS`).
 */
export function writeVersion(now: number = Date.now()): number {
  lastVersion = Math.max(now * 1000, lastVersion + 1);
  return lastVersion;
}

// --- the shape of a Postgres row, without Postgres -------------------------------------------------

const CH_TIME = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{6}$/;

/**
 * A time as `chTime` writes it: `YYYY-MM-DD HH:MM:SS.ffffff`, UTC. A text already in that form
 * (a Postgres clock read with `chTime`) is kept as is, with its microseconds.
 */
export function chTimeOf(value: Date | string): string {
  if (typeof value === "string" && CH_TIME.test(value)) return value;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error(`not a time: ${String(value)}`);
  return `${date.toISOString().slice(0, 23).replace("T", " ")}000`;
}

/** Compares two jsonb object keys as Postgres orders them: the shorter first, then by bytes. */
function jsonbKeyOrder(a: string, b: string): number {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  return left.length - right.length || Buffer.compare(left, right);
}

/**
 * A value as Postgres prints it as `jsonb::text`: object keys in jsonb's order, `", "` and `": "`
 * between items. Strings escape as `JSON.stringify` does, which is what Postgres does too.
 */
export function pgJsonText(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (Array.isArray(value)) return `[${value.map(pgJsonText).join(", ")}]`;
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => jsonbKeyOrder(a, b));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}: ${pgJsonText(item)}`).join(", ")}}`;
  }
  return JSON.stringify(value);
}

/** `jsonb::text` of a nullable column: null stays null. */
export function pgJsonTextOrNull(value: unknown): string | null {
  return value === null || value === undefined ? null : pgJsonText(value);
}

/** A jsonb object as `chMap` makes it: a string value as is, another as its jsonb text. */
export function chMapOf(value: Record<string, unknown> | null | undefined): Record<string, string> {
  const map: Record<string, string> = {};
  // In the key order of `jsonb`, as the read-back of the stored row gives it: a Map keeps its order.
  const entries = Object.entries(value ?? {}).sort(([a], [b]) => jsonbKeyOrder(a, b));
  for (const [key, item] of entries) {
    if (item === undefined) continue;
    map[key] = typeof item === "string" ? item : pgJsonText(item);
  }
  return map;
}

const ZERO = BigInt(0);
const ONE = BigInt(1);

/**
 * A `numeric(p, scale)` value as Postgres prints it: rounded half away from zero to `scale`
 * places, with all of them. Null stays null.
 */
export function numericText(
  value: string | number | null | undefined,
  scale: number,
): string | null {
  if (value === null || value === undefined) return null;
  const text = typeof value === "number" ? value.toString() : value.trim();
  const match = /^([+-]?)(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(text);
  if (!match) throw new Error(`not a number: ${text}`);
  const [, sign = "", whole = "", fraction = "", exponent = "0"] = match;
  // The digits, and how many of them come before the point.
  const digits = `${whole}${fraction}` || "0";
  const kept = whole.length + Number(exponent) + scale;
  let scaled: bigint;
  if (kept < 0) scaled = ZERO;
  else if (kept >= digits.length) scaled = BigInt(digits + "0".repeat(kept - digits.length));
  else {
    scaled = kept === 0 ? ZERO : BigInt(digits.slice(0, kept));
    if (Number(digits[kept]) >= 5) scaled += ONE;
  }
  const body = scaled.toString().padStart(scale + 1, "0");
  const out = scale === 0 ? body : `${body.slice(0, -scale)}.${body.slice(-scale)}`;
  return sign === "-" && scaled !== ZERO ? `-${out}` : out;
}

// --- read after write --------------------------------------------------------------------------------

/** How long a write of the setting waits for every replica to confirm it. */
const QUORUM_TIMEOUT_MS = 10_000;

let replicaCount: { cluster: string; count: Promise<number> } | undefined;

/**
 * The rule that lets a read see the rows the same batch wrote a moment before, on any replica (a log
 * joined to its span, the session of a run): with a cluster (`telemetry.clickhouse.cluster`), each
 * write of the setting waits until every replica of the shard holds it (`insert_quorum` = the
 * replicas). A lagging replica fails the write after {@link QUORUM_TIMEOUT_MS}, so the batch is
 * tried again; a read then needs no setting of its own. Without a cluster there is one server, and
 * a write that returned is read at once. `select_sequential_consistency` is not used: with parallel
 * quorum writes it can return no row for a write that is confirmed (`read-after-write` test).
 */
export async function readAfterWriteSettings(
  client: ClickHouseClient,
): Promise<ClickHouseSettings> {
  const cluster = getConfig().telemetry.clickhouse.cluster;
  if (!cluster) return {};
  if (replicaCount?.cluster !== cluster) {
    const count = client
      .query({
        query: `SELECT count() AS n FROM system.clusters
          WHERE cluster = {cluster:String} AND shard_num = 1`,
        query_params: { cluster },
        format: "JSONEachRow",
      })
      .then(async (result) => Number(((await result.json()) as { n: string }[])[0]?.n ?? 1));
    replicaCount = { cluster, count };
    count.catch(() => {
      replicaCount = undefined;
    });
  }
  const replicas = await replicaCount.count;
  return replicas > 1
    ? { insert_quorum: String(replicas), insert_quorum_timeout: QUORUM_TIMEOUT_MS }
    : {};
}

// --- the write ---------------------------------------------------------------------------------------

/** A ClickHouse row of a builder. Fields that start with `_` are the write's own, not written. */
export type BuiltRow = Record<string, unknown> & { _key: string };

/** A write of the setting that failed after its tries: it fails the batch. */
export class ClickHouseOnlyWriteError extends Error {
  constructor(
    readonly table: OnlyTable,
    readonly projectId: string,
    cause: unknown,
  ) {
    super(
      `ClickHouse write of ${table} failed (CLICKHOUSE_ONLY): ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    );
    this.name = "ClickHouseOnlyWriteError";
  }
}

/**
 * The client of a write of the setting. Throws when ClickHouse is not reachable or not migrated:
 * with the setting on, a write that cannot reach ClickHouse has nowhere else to go.
 */
export async function onlyClient(): Promise<ClickHouseClient> {
  if (!clickHouseMigrated())
    throw new Error(
      "ClickHouse migrations of the telemetry tables are not complete (CLICKHOUSE_ONLY)",
    );
  const client = await clickHouse();
  if (!client) throw new Error("CLICKHOUSE_ONLY is on without a ClickHouse client");
  return client;
}

/**
 * The client of a read that stored rows of the four tables need when ClickHouse is their only
 * store, or null to read Postgres as before (the setting is off). Throws as {@link onlyClient}.
 */
export async function onlyReadClient(): Promise<ClickHouseClient | null> {
  return clickHouseOnly() ? onlyClient() : null;
}

/** The waits before the second and the third try, in ms (as the dual write). */
const RETRY_WAITS_MS = [100, 500];

/** Runs `work` up to three times; after the last failure it is logged, counted and thrown. */
export async function withOnlyRetries<T>(
  table: OnlyTable,
  projectId: string,
  rows: number,
  work: (client: ClickHouseClient) => Promise<T>,
  count: (message: string) => Promise<void> = () => Promise.resolve(),
): Promise<T> {
  let error: unknown;
  for (let attempt = 0; attempt <= RETRY_WAITS_MS.length; attempt += 1) {
    if (attempt > 0)
      await new Promise((resolve) => setTimeout(resolve, RETRY_WAITS_MS[attempt - 1]));
    try {
      return await work(await onlyClient());
    } catch (failure) {
      error = failure;
    }
  }
  const message = error instanceof Error ? error.message : String(error);
  logger.warn({ table, projectId, rows, error: message }, "clickhouse_write_failed");
  await count(message);
  throw new ClickHouseOnlyWriteError(table, projectId, error);
}

/**
 * The keys of `keys` that ClickHouse holds as a live row of `table` in this project: `keyExpr` is
 * the key's ClickHouse expression (`id`, or `concat(scorer_id, ':', trace_id)`).
 */
export async function storedClickHouseKeys(
  client: ClickHouseClient,
  table: OnlyTable,
  keyExpr: string,
  projectId: string,
  keys: readonly string[],
): Promise<Set<string>> {
  if (keys.length === 0) return new Set();
  const result = await client.query({
    query: `SELECT DISTINCT toString(${keyExpr}) AS k FROM ${quoteIdentifier(table)} FINAL
      WHERE project_id = {projectId:String} AND (${keyExpr}) IN {keys:Array(String)} AND is_deleted = 0`,
    query_params: { projectId, keys: [...new Set(keys)] },
    format: "JSONEachRow",
  });
  return new Set(((await result.json()) as { k: string }[]).map((row) => row.k));
}

/** The live rows of these keys, as ClickHouse holds them (for a merge with a new row). */
export async function storedClickHouseRows(
  client: ClickHouseClient,
  table: OnlyTable,
  keyExpr: string,
  projectId: string,
  keys: readonly string[],
): Promise<Map<string, BuiltRow>> {
  if (keys.length === 0) return new Map();
  const result = await client.query({
    query: `SELECT *, toString(${keyExpr}) AS _key FROM ${quoteIdentifier(table)} FINAL
      WHERE project_id = {projectId:String} AND (${keyExpr}) IN {keys:Array(String)} AND is_deleted = 0`,
    query_params: { projectId, keys: [...new Set(keys)] },
    format: "JSONEachRow",
  });
  const rows = (await result.json()) as BuiltRow[];
  return new Map(rows.map((row) => [row._key, row]));
}
