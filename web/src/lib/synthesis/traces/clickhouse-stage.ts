import { AsyncLocalStorage } from "node:async_hooks";
import type { ClickHouseClient } from "@clickhouse/client";
import { type SQL, sql } from "drizzle-orm";
import { spansReader } from "@/lib/ingest/otlp/clickhouse-write";
import { clickHouseOnly, onlyReadClient, writeVersion } from "@/lib/platform/clickhouse/only";
import { ch, chRows } from "@/lib/platform/clickhouse/read-sql";
import {
  type CopyRow,
  runWithStagedTables,
  type TableReader,
  withClickHouseWrites,
  writeClickHouseRows,
} from "@/lib/platform/clickhouse/write";
import type { getDb } from "@/lib/platform/db/client";
import { tracesReader } from "./clickhouse-write";

/**
 * With `telemetry.clickhouse.only`, the jobs that change stored spans and summaries in place (the
 * summary sweep, a reprice, the backfills) run their own Postgres SQL on a stage: inside their
 * transaction, temporary tables named `otel_spans` and `otel_trace_summaries` hold the ClickHouse
 * rows of the traces they touch. A temporary table comes first in the search path, so the SQL is
 * the one that runs with both stores, unchanged. When the work ends, each table's reader reads the
 * stage back in ClickHouse's shape, as the dual write reads Postgres, and the rows that changed are
 * written to ClickHouse as new versions (`writeClickHouseRows`). The same rows as with both stores,
 * by construction. The tables are dropped at the end, and at the commit in any case.
 */

export type StageDb = Pick<ReturnType<typeof getDb>, "execute">;
export type StagedTrace = { projectId: string; traceId: string };

type Stage = {
  tx: StageDb;
  client: ClickHouseClient;
  /** The staged traces, by project. */
  traces: Map<string, Set<string>>;
  /** Each staged row as ClickHouse held it, less its version: what tells a changed row. */
  before: Map<string, string>;
};

const stages = new AsyncLocalStorage<Stage>();

const SPANS: TableReader & { table: "spans" } = { ...spansReader, table: "spans" };
const TRACES: TableReader & { table: "traces" } = { ...tracesReader, table: "traces" };

/**
 * Runs `work` on a stage, when the setting is on (else it just runs it). `tx` must be a
 * transaction: the stage lives until its commit. A stage inside a stage of the same `tx` is the
 * outer one.
 */
export async function withClickHouseStage<T>(tx: StageDb, work: () => Promise<T>): Promise<T> {
  if (!clickHouseOnly()) return work();
  if (stages.getStore()?.tx === tx) return work();
  const client = await onlyReadClient();
  if (!client) throw new Error("CLICKHOUSE_ONLY: no ClickHouse client for the stage");
  for (const table of ["otel_spans", "otel_trace_summaries"]) {
    await tx.execute(
      sql.raw(
        `create temporary table ${table} (like public.${table} including defaults including indexes) on commit drop`,
      ),
    );
  }
  const stage: Stage = { tx, client, traces: new Map(), before: new Map() };
  try {
    const result = await stages.run(stage, () =>
      runWithStagedTables(new Set(["spans", "traces"]), work),
    );
    await writeChanged(stage);
    return result;
  } finally {
    await tx.execute(
      sql.raw("drop table if exists pg_temp.otel_spans, pg_temp.otel_trace_summaries"),
    );
  }
}

/** Whether a stage is open: the SQL that reads `otel_spans` reads the staged rows. */
export function inClickHouseStage(): boolean {
  return stages.getStore() !== undefined;
}

/**
 * Puts the spans and the summaries of these traces on the open stage, once each. With the setting
 * off, nothing. With it on and no stage open, it throws: a job runs inside `withClickHouseStage`.
 */
export async function stageTraces(traces: ReadonlyArray<StagedTrace>): Promise<void> {
  if (!clickHouseOnly()) return;
  const stage = stages.getStore();
  if (!stage)
    throw new Error("CLICKHOUSE_ONLY: stored spans are changed on a stage (withClickHouseStage)");
  const fresh = new Map<string, string[]>();
  for (const { projectId, traceId } of traces) {
    const staged = stage.traces.get(projectId) ?? new Set<string>();
    stage.traces.set(projectId, staged);
    if (staged.has(traceId)) continue;
    staged.add(traceId);
    fresh.set(projectId, [...(fresh.get(projectId) ?? []), traceId]);
  }
  for (const [projectId, traceIds] of fresh) {
    for (let offset = 0; offset < traceIds.length; offset += CHUNK) {
      const chunk = traceIds.slice(offset, offset + CHUNK);
      await copyRows(stage, "otel_spans", await spanRows(stage.client, projectId, chunk));
      await copyRows(
        stage,
        "otel_trace_summaries",
        await summaryRows(stage.client, projectId, chunk),
      );
      for (const row of await readStaged(stage.tx, SPANS, projectId, chunk))
        stage.before.set(`spans:${projectId}:${row._key}`, comparable(row));
      for (const row of await readStaged(stage.tx, TRACES, projectId, chunk))
        stage.before.set(`traces:${projectId}:${row._key}`, comparable(row));
    }
  }
}

const CHUNK = 500;

/** The rows of the stage that are new or changed, to ClickHouse. */
async function writeChanged(stage: Stage): Promise<void> {
  for (const [projectId, traceIds] of stage.traces) {
    const traces = [...traceIds];
    for (let offset = 0; offset < traces.length; offset += CHUNK) {
      const chunk = traces.slice(offset, offset + CHUNK);
      for (const reader of [SPANS, TRACES]) {
        const changed = (await readStaged(stage.tx, reader, projectId, chunk)).filter(
          (row) => stage.before.get(`${reader.table}:${projectId}:${row._key}`) !== comparable(row),
        );
        const version = writeVersion();
        await writeClickHouseRows(
          stage.tx,
          reader,
          projectId,
          changed.map((row) => ({ ...row, version })),
          // A span whose start changed is deleted under its old one.
          { moved: reader.table === "spans" },
        );
      }
    }
  }
}

/** The staged rows of these traces, in ClickHouse's shape: the reader's own read. */
async function readStaged(
  tx: StageDb,
  reader: TableReader,
  projectId: string,
  traceIds: readonly string[],
): Promise<(CopyRow & { _key: string })[]> {
  const keys =
    reader.table === "spans"
      ? (
          (await tx.execute(sql`select id::text as id from otel_spans
            where project_id = ${projectId}::uuid and trace_id in ${list(traceIds)}`)) as unknown as {
            rows: { id: string }[];
          }
        ).rows.map((row) => row.id)
      : [...traceIds];
  if (keys.length === 0) return [];
  return (await reader.read(tx as never, projectId, keys, 0)) as (CopyRow & { _key: string })[];
}

function comparable(row: CopyRow): string {
  const { version: _version, ...rest } = row as Record<string, unknown>;
  return JSON.stringify(rest);
}

function list(values: readonly string[]): SQL {
  return sql`(${sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  )})`;
}

/** Inserts ClickHouse rows into a staged table: the columns by name, the types of the table. */
async function copyRows(
  stage: Stage,
  table: "otel_spans" | "otel_trace_summaries",
  rows: readonly Record<string, unknown>[],
): Promise<void> {
  if (rows.length === 0) return;
  const columns = Object.keys(rows[0] ?? {})
    .map((name) => `"${name}"`)
    .join(", ");
  await stage.tx.execute(sql`
    insert into ${sql.raw(table)} (${sql.raw(columns)})
    select ${sql.raw(columns)} from json_populate_recordset(null::${sql.raw(table)}, ${JSON.stringify(rows)}::json)`);
}

/** A ClickHouse `DateTime64` text as an ISO time Postgres reads as UTC. */
function utc(value: unknown): string | null {
  return typeof value === "string" ? `${value.replace(" ", "T")}Z` : null;
}

function parsed(value: unknown): unknown {
  return typeof value === "string" && value !== "" ? JSON.parse(value) : null;
}

/** A Map has no NULL: an empty one stands for no properties. */
function mapOrNull(value: unknown): Record<string, string> | null {
  return value && typeof value === "object" && Object.keys(value).length > 0
    ? (value as Record<string, string>)
    : null;
}

/** The `spans` rows of these traces, as `otel_spans` columns. */
async function spanRows(
  client: ClickHouseClient,
  projectId: string,
  traceIds: readonly string[],
): Promise<Record<string, unknown>[]> {
  const rows = await chRows<Record<string, unknown>>(
    client,
    ch`SELECT * EXCEPT (version, is_deleted, attributes, cost_usd),
        if(cost_usd IS NULL, NULL, toDecimalString(cost_usd, 6)) AS cost_usd
      FROM spans FINAL
      WHERE project_id = ${projectId} AND trace_id IN ${[...traceIds]} AND is_deleted = 0`,
  );
  return rows.map(({ attributes_json, ...row }) => ({
    ...row,
    started_at: utc(row.started_at),
    ended_at: utc(row.ended_at),
    received_at: utc(row.received_at),
    attributes: parsed(attributes_json) ?? {},
    experiment_attrs: parsed(row.experiment_attrs) ?? {},
    events: parsed(row.events),
    links: parsed(row.links),
    properties: mapOrNull(row.properties),
  }));
}

/** The `traces` rows of these traces, as `otel_trace_summaries` columns. */
async function summaryRows(
  client: ClickHouseClient,
  projectId: string,
  traceIds: readonly string[],
): Promise<Record<string, unknown>[]> {
  const rows = await chRows<Record<string, unknown>>(
    client,
    ch`SELECT * EXCEPT (version, is_deleted, cost_usd), toDecimalString(cost_usd, 6) AS cost_usd
      FROM traces FINAL
      WHERE project_id = ${projectId} AND trace_id IN ${[...traceIds]} AND is_deleted = 0`,
  );
  return rows.map((row) => ({
    ...row,
    started_at: utc(row.started_at),
    spans_max_received_at: utc(row.spans_max_received_at),
    updated_at: utc(row.updated_at),
    properties: row.properties ?? {},
  }));
}

/** A database that can open a transaction: a job's own handle. */
type TransactionDb = StageDb & {
  // biome-ignore lint/suspicious/noExplicitAny: each job's own transaction type.
  transaction<T>(work: (tx: any) => Promise<T>): Promise<T>;
};

/**
 * Runs one batch of a job that changes these traces in place. With the setting off, `work` runs on
 * `db`, as before. With it on, it runs in a transaction, on a stage of the traces, and the rows it
 * changed are written to ClickHouse after the commit.
 */
export async function onClickHouseStage<T, D extends TransactionDb>(
  db: D,
  traces: ReadonlyArray<StagedTrace>,
  work: (db: D) => Promise<T>,
): Promise<T> {
  if (!clickHouseOnly()) return work(db);
  return withClickHouseWrites(db as never, () =>
    db.transaction((tx: D) =>
      withClickHouseStage(tx, async () => {
        await stageTraces(traces);
        return work(tx);
      }),
    ),
  );
}
