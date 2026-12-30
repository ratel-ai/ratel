import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import type { ClickHouseClient } from "@clickhouse/client";
import { sql } from "drizzle-orm";
import { spansReader } from "@/lib/ingest/otlp/clickhouse-write";
import { onlyClient, writeVersion } from "@/lib/platform/clickhouse/only";
import { type ChSql, ch, chRows, raw, SENDS_PROGRESS } from "@/lib/platform/clickhouse/read-sql";
import {
  type CopyRow,
  chMap,
  chTime,
  keyList,
  type OnlyWriter,
  runWithStagedTables,
  selectRows,
  withClickHouseWrites,
  writeClickHouseRows,
} from "@/lib/platform/clickhouse/write";
import type { getDb } from "@/lib/platform/db/client";
import { isIndexed, startedOnOneOf } from "./clickhouse/day-range";
import { tracesReader } from "./clickhouse-write";

/**
 * The jobs that change stored spans and summaries in place (the summary sweep, a reprice, the
 * backfills) run their own Postgres SQL on a stage: inside their transaction, temporary tables
 * named `otel_spans` and `otel_trace_summaries` hold the ClickHouse rows of the traces they touch
 * (ClickHouse is the only store of both, ADR-0025). The stage defines its tables itself
 * ({@link STAGE_TABLES}), so it needs no Postgres table of the same name. When the work ends, the
 * stage is read back in ClickHouse's shape and the rows that changed are written to ClickHouse as
 * new versions (`writeClickHouseRows`). The tables are dropped at the end, and at the commit in
 * any case.
 */

export type StageDb = Pick<ReturnType<typeof getDb>, "execute">;
/** The UTC days the spans of a trace started on, as they were at `asOf` (a `writeVersion`). */
export type SeenDays = { on: readonly string[]; asOf: number };

/**
 * A trace to stage. With `days`, only the spans of those days are read. The trace can have grown
 * since they were read: when its summary was written after that, it is read whole. A new span that is
 * in no summary yet is left to the sweep, which writes the whole summary after this.
 */
export type StagedTrace = { projectId: string; traceId: string; days?: SeenDays };

/**
 * The version of the summary of each staged trace after a correction, by {@link stagedKey}
 * ({@link withClickHouseStage}).
 */
export type Correction = Map<string, number>;

type Stage = {
  tx: StageDb;
  client: ClickHouseClient;
  /** The staged traces, by project. */
  traces: Map<string, Set<string>>;
  /** The staged traces as they were read: a part of a project at a time. */
  chunks: { projectId: string; traceIds: string[] }[];
  /** A hash of each staged row as ClickHouse held it, less its version: what tells a changed row. */
  before: Map<string, string>;
  /** The version of each staged row, by the keys of `before`. */
  versions: Map<string, number>;
  correction?: Correction;
};

const stages = new AsyncLocalStorage<Stage>();

/**
 * The staged tables: the columns of the ClickHouse `spans` and `traces` rows, in Postgres types,
 * with the keys the jobs' SQL needs (`on conflict (project_id, trace_id)` of the sweep).
 */
const STAGE_TABLES = [
  `create temporary table otel_spans (
    id uuid primary key,
    project_id uuid not null,
    received_at timestamptz not null default now(),
    trace_id text not null,
    span_id text not null,
    event_id text,
    source_id text,
    parent_span_id text,
    name text not null,
    kind integer not null,
    span_class text not null,
    started_at timestamptz not null,
    ended_at timestamptz not null,
    duration_ms double precision not null,
    status_code integer not null,
    status_message text,
    service_name text,
    scope_name text,
    operation_name text,
    provider_name text,
    model text,
    input_tokens integer,
    output_tokens integer,
    cached_tokens integer,
    reasoning_tokens integer,
    cost_usd numeric(12, 6),
    ttft_ms double precision,
    search_origin text,
    search_target text,
    search_query text,
    search_top_k integer,
    search_hit_count integer,
    experiment_name text,
    experiment_arm text,
    experiment_role text,
    experiment_attrs jsonb not null default '{}'::jsonb,
    attributes jsonb not null,
    attrs_truncated boolean not null default false,
    agent_key text,
    agent_source text,
    caller_agent_key text,
    mcp_server text,
    mcp_server_source text,
    mcp_role text,
    mcp_session_id text,
    mcp_client text,
    session_id text,
    session_key_rank smallint,
    end_user_id text,
    events jsonb,
    links jsonb,
    properties jsonb
  ) on commit drop`,
  "create index on pg_temp.otel_spans (project_id, trace_id)",
  `create temporary table otel_trace_summaries (
    project_id uuid not null,
    trace_id text not null,
    started_at timestamptz not null,
    duration_ms double precision not null,
    has_error boolean not null,
    root_error boolean,
    run_failed boolean,
    input_tokens bigint not null,
    output_tokens bigint not null,
    cost_usd numeric(18, 6) not null,
    tool_calls integer,
    llm_calls integer,
    first_input_tokens integer,
    idle_ms double precision,
    max_gap_ms double precision,
    finish_reason text,
    ttft_ms double precision,
    models text[] not null default '{}'::text[],
    tools text[] not null default '{}'::text[],
    service_name text,
    environment text,
    agents text[] not null default '{}'::text[],
    mcp_servers text[] not null default '{}'::text[],
    geo_country text,
    geo_region text,
    session_id text,
    end_user_id text,
    properties jsonb not null default '{}'::jsonb,
    spans_max_received_at timestamptz not null,
    updated_at timestamptz not null default now(),
    primary key (project_id, trace_id)
  ) on commit drop`,
];

const SPANS: OnlyWriter = { ...spansReader, table: "spans" };
const TRACES: OnlyWriter = { ...tracesReader, table: "traces" };

/**
 * Runs `work` on a stage. `tx` must be a transaction: the stage lives until its commit. A stage
 * inside a stage of the same `tx` is the outer one.
 *
 * With `correction`, the work corrects a value of rows that are right otherwise (a re-price): each
 * changed row is written as the next version of the row that was read. So every other write since
 * that read wins (a sweep that added new spans to a summary), and the caller finds the rows that
 * lost by the versions in `correction`. A correction never changes the start of a span.
 */
export async function withClickHouseStage<T>(
  tx: StageDb,
  work: () => Promise<T>,
  { correction }: { correction?: Correction } = {},
): Promise<T> {
  if (stages.getStore()?.tx === tx) return work();
  const client = await onlyClient();
  for (const statement of STAGE_TABLES) await tx.execute(sql.raw(statement));
  const stage: Stage = {
    tx,
    client,
    traces: new Map(),
    chunks: [],
    before: new Map(),
    versions: new Map(),
    correction,
  };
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

/**
 * Puts the spans and the summaries of these traces on the open stage, once each. With no stage
 * open, it throws: a job runs inside `withClickHouseStage`.
 */
export async function stageTraces(traces: ReadonlyArray<StagedTrace>): Promise<void> {
  const stage = stages.getStore();
  if (!stage) throw new Error("stored spans are changed on a stage (withClickHouseStage)");
  // The traces of one day share a read, and so do those of more than one: each read has the days it
  // needs. A day that the index cannot find is not added to the days of other traces.
  const fresh = new Map<string, { projectId: string; days?: SeenDays; traceIds: string[] }>();
  for (const { projectId, traceId, days } of traces) {
    const staged = stage.traces.get(projectId) ?? new Set<string>();
    stage.traces.set(projectId, staged);
    if (staged.has(traceId)) continue;
    staged.add(traceId);
    const key = `${projectId}:${days && readOf(days.on)}`;
    const group = fresh.get(key) ?? { projectId, days, traceIds: [] };
    if (days && group.days && days !== group.days)
      group.days = {
        on: [...new Set([...group.days.on, ...days.on])],
        asOf: Math.min(group.days.asOf, days.asOf),
      };
    group.traceIds.push(traceId);
    fresh.set(key, group);
  }
  for (const { projectId, days, traceIds } of fresh.values()) {
    const chunks = stage.correction
      ? await chunksBySize(stage.client, projectId, traceIds, days?.on)
      : chunksOf(traceIds);
    for (const chunk of chunks) await stageChunk(stage, projectId, chunk, days);
  }
}

const CHUNK = 500;
/**
 * The content that a chunk of a correction holds at most; a larger trace is a chunk of its own. A
 * correction runs over all the stored traces, and some projects store large messages.
 */
const CHUNK_BYTES = 32 * 1024 * 1024;

/** What a span takes with no content. */
const SPAN_BYTES = 1_000;

function chunksOf(traceIds: readonly string[]): string[][] {
  const chunks: string[][] = [];
  for (let from = 0; from < traceIds.length; from += CHUNK)
    chunks.push(traceIds.slice(from, from + CHUNK));
  return chunks;
}

/** The traces in chunks of at most {@link CHUNK} traces and {@link CHUNK_BYTES} of content. */
async function chunksBySize(
  client: ClickHouseClient,
  projectId: string,
  traceIds: readonly string[],
  days: readonly string[] | undefined,
): Promise<string[][]> {
  const sizes = await chRows<{ traceId: string; bytes: number }>(
    client,
    ch`SELECT trace_id AS traceId,
        sum(${raw(String(SPAN_BYTES))} + length(attributes_json) + length(coalesce(events, '')) + length(coalesce(links, '')))
          AS bytes
      FROM spans
      WHERE project_id = ${projectId} AND ${days ? startedOnOneOf(days) : EVERY_DAY}
        AND trace_id IN ${[...traceIds]}
      GROUP BY trace_id`,
    SENDS_PROGRESS,
  );
  const sizeOf = new Map(sizes.map(({ traceId, bytes }) => [traceId, bytes]));
  const chunks: string[][] = [];
  let left = 0;
  for (const traceId of traceIds) {
    const bytes = sizeOf.get(traceId) ?? 0;
    const chunk = chunks.at(-1);
    if (chunk && chunk.length < CHUNK && bytes <= left) {
      chunk.push(traceId);
      left -= bytes;
    } else {
      chunks.push([traceId]);
      left = CHUNK_BYTES - bytes;
    }
  }
  return chunks;
}

/** Which read of a stage takes a trace with these days. */
function readOf(days: readonly string[]): string {
  const [day] = days;
  if (days.length === 1 && day) return day;
  const sorted = [...days].sort();
  return isIndexed({ from: sorted[0] ?? "", to: sorted.at(-1) ?? "" }) ? "many" : "not indexed";
}

/** Stages some traces of a project. */
async function stageChunk(
  stage: Stage,
  projectId: string,
  chunk: string[],
  days: SeenDays | undefined,
): Promise<void> {
  const summaries = await summaryRows(stage.client, projectId, chunk);
  const grown = new Set(days ? tracesWrittenSince(summaries, days.asOf) : []);
  const same = chunk.filter((traceId) => !grown.has(traceId));
  const spans = [
    ...(same.length > 0 ? await spanRows(stage.client, projectId, same, days?.on) : []),
    ...(grown.size > 0 ? await spanRows(stage.client, projectId, [...grown]) : []),
  ];
  await copyRows(stage, SPANS, projectId, spans);
  await copyRows(stage, TRACES, projectId, summaries);
  stage.chunks.push({ projectId, traceIds: chunk });
  for (const writer of [SPANS, TRACES]) {
    for (const row of await readStaged(stage.tx, writer, projectId, chunk))
      stage.before.set(stagedKey(writer.table, projectId, row._key), comparable(row));
  }
}

/** The key of a row in the maps of a stage. */
export function stagedKey(table: string, projectId: string, key: string): string {
  return `${table}:${projectId}:${key}`;
}

/** The traces whose summary was written after `asOf`. A correction only adds one to the version, so it is none. */
function tracesWrittenSince(summaries: readonly Record<string, unknown>[], asOf: number): string[] {
  return summaries.flatMap((row) =>
    Number(row.version) > asOf - CLOCK_MARGIN_US ? [row.trace_id as string] : [],
  );
}

/** The versions come from the clocks of several machines, and are set before the row is written. */
const CLOCK_MARGIN_US = 5 * 60_000_000;
/** The rows of the stage that are new or changed, to ClickHouse. */
async function writeChanged(stage: Stage): Promise<void> {
  // A correction writes the summary first. When the write stops between the two, the spans still
  // have the old value, so the next run finds them and writes both again.
  const writers = stage.correction ? [TRACES, SPANS] : [SPANS, TRACES];
  for (const { projectId, traceIds } of stage.chunks) {
    for (const writer of writers) {
      const rows = await readStaged(stage.tx, writer, projectId, traceIds);
      const now = writeVersion();
      const changed: CopyRow[] = [];
      for (const row of rows) {
        const key = stagedKey(writer.table, projectId, row._key);
        const same = stage.before.get(key) === comparable(row);
        const read = stage.versions.get(key) ?? 0;
        const version = stage.correction ? read + 1 : now;
        if (writer.table === "traces") stage.correction?.set(key, same ? read : version);
        if (!same) changed.push({ ...row, version });
      }
      await writeClickHouseRows(stage.tx, writer, projectId, changed, {
        // A span whose start changed is deleted under its old one. A correction changes none.
        moved: writer.table === "spans" && !stage.correction,
      });
    }
  }
}

/** The staged rows of these traces, in ClickHouse's shape. */
async function readStaged(
  tx: StageDb,
  writer: OnlyWriter,
  projectId: string,
  traceIds: readonly string[],
): Promise<(CopyRow & { _key: string })[]> {
  if (traceIds.length === 0) return [];
  const rows =
    writer.table === "spans"
      ? sql`select ${spanColumns} from pg_temp.otel_spans s
          where s.project_id = ${projectId}::uuid and s.trace_id in ${keyList(traceIds)}`
      : sql`select ${traceColumns} from pg_temp.otel_trace_summaries t
          where t.project_id = ${projectId}::uuid and t.trace_id in ${keyList(traceIds)}`;
  return selectRows<CopyRow>(tx, rows);
}

/** The columns of a `spans` row, from the staged span aliased `s` (version 0: the write sets it). */
const spanColumns = sql`s.project_id::text as project_id, s.trace_id, s.span_id, s.id::text as id,
  s.parent_span_id, s.event_id, s.source_id, s.name, s.kind, s.span_class,
  ${chTime(sql`s.started_at`)} as started_at, ${chTime(sql`s.ended_at`)} as ended_at,
  s.duration_ms, s.ttft_ms, s.status_code, s.status_message, s.service_name, s.scope_name,
  s.operation_name,
  s.provider_name, s.model, s.input_tokens, s.output_tokens, s.cached_tokens, s.reasoning_tokens,
  s.cost_usd::text as cost_usd, s.search_origin, s.search_target, s.search_query, s.search_top_k,
  s.search_hit_count, s.experiment_name, s.experiment_arm, s.experiment_role,
  s.experiment_attrs::text as experiment_attrs, ${chMap(sql`s.attributes`)} as attributes,
  s.attributes::text as attributes_json, s.attrs_truncated, s.agent_key, s.agent_source,
  s.caller_agent_key, s.mcp_server, s.mcp_server_source, s.mcp_role, s.mcp_session_id,
  s.mcp_client, s.session_id, s.session_key_rank, s.end_user_id, s.events::text as events,
  s.links::text as links, ${chMap(sql`s.properties`)} as properties,
  ${chTime(sql`s.received_at`)} as received_at, 0::int8 as version, 0 as is_deleted,
  s.id::text as _key`;

/** The columns of a `traces` row, from the staged summary aliased `t`. */
const traceColumns = sql`t.project_id::text as project_id, t.trace_id,
  ${chTime(sql`t.started_at`)} as started_at, t.duration_ms, t.has_error, t.root_error,
  t.run_failed, t.input_tokens, t.output_tokens, t.cost_usd::text as cost_usd,
  t.tool_calls, t.llm_calls, t.first_input_tokens, t.idle_ms, t.max_gap_ms,
  t.finish_reason, t.ttft_ms, t.models, t.tools, t.agents, t.mcp_servers, t.service_name,
  t.environment, t.geo_country, t.geo_region, t.session_id, t.end_user_id,
  ${chMap(sql`t.properties`)} as properties,
  ${chTime(sql`t.spans_max_received_at`)} as spans_max_received_at,
  ${chTime(sql`t.updated_at`)} as updated_at, 0::int8 as version, 0 as is_deleted,
  t.trace_id as _key`;

function comparable(row: CopyRow): string {
  const { version: _version, ...rest } = row as Record<string, unknown>;
  return createHash("sha1").update(JSON.stringify(rest)).digest("base64");
}

/**
 * Inserts ClickHouse rows into the staged table of `writer`: the columns by name, the types of the
 * table. The version of each row stays on the stage.
 */
async function copyRows(
  stage: Stage,
  writer: OnlyWriter,
  projectId: string,
  versioned: readonly Record<string, unknown>[],
): Promise<void> {
  if (versioned.length === 0) return;
  const table = writer.table === "spans" ? "otel_spans" : "otel_trace_summaries";
  const rows = versioned.map(({ version, ...row }) => {
    const key = String(writer.table === "spans" ? row.id : row.trace_id);
    stage.versions.set(stagedKey(writer.table, projectId, key), Number(version));
    return row;
  });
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

const EVERY_DAY: ChSql = raw("1");

/** The `spans` rows of these traces (those of `days` only, when given), as `otel_spans` columns. */
async function spanRows(
  client: ClickHouseClient,
  projectId: string,
  traceIds: readonly string[],
  days?: readonly string[],
): Promise<Record<string, unknown>[]> {
  const rows = await chRows<Record<string, unknown>>(
    client,
    ch`SELECT * EXCEPT (is_deleted, attributes, cost_usd),
        if(cost_usd IS NULL, NULL, toDecimalString(cost_usd, 6)) AS cost_usd
      FROM spans FINAL
      WHERE project_id = ${projectId} AND ${days ? startedOnOneOf(days) : EVERY_DAY}
        AND trace_id IN ${[...traceIds]} AND is_deleted = 0`,
    SENDS_PROGRESS,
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
    ch`SELECT * EXCEPT (is_deleted, cost_usd), toDecimalString(cost_usd, 6) AS cost_usd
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
 * Runs one batch of a job that changes these traces in place: in a transaction, on a stage of the
 * traces. The rows it changed are written to ClickHouse after the commit.
 */
export async function onClickHouseStage<T, D extends TransactionDb>(
  db: D,
  traces: ReadonlyArray<StagedTrace>,
  work: (db: D) => Promise<T>,
): Promise<T> {
  return withClickHouseWrites(db as never, () =>
    db.transaction((tx: D) =>
      withClickHouseStage(tx, async () => {
        await stageTraces(traces);
        return work(tx);
      }),
    ),
  );
}
