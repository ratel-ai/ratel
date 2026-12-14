import { gunzipSync } from "node:zlib";
import { type SQL, sql } from "drizzle-orm";
import { spansReader } from "@/lib/ingest/otlp/clickhouse-write";
import { decodeOtlp } from "@/lib/ingest/otlp/decode";
import { otelSpanRowId } from "@/lib/ingest/otlp/span-rows";
import type { AttrMap, DecodedSpan } from "@/lib/ingest/otlp/types";
import { type OtlpRawExportBody, readOtlpRawExportPage } from "@/lib/ingest/otlp-raw/store";
import { propertyValues, storedPropertyNames } from "@/lib/ingest/properties/keys";
import { standardProperty } from "@/lib/ingest/properties/standard";
import { loadIndexedProperties } from "@/lib/ingest/properties/store";
import { onlyReadClient } from "@/lib/platform/clickhouse/only";
import { ch, chRows, raw } from "@/lib/platform/clickhouse/read-sql";
import { executeAndWrite } from "@/lib/platform/clickhouse/write";
import type { getDb } from "@/lib/platform/db/client";
import { onClickHouseStage } from "@/lib/synthesis/traces/clickhouse-stage";
import { tracesReader } from "@/lib/synthesis/traces/clickhouse-write";
import { TRACE_PROPERTIES } from "@/lib/synthesis/traces/summary-refresh";

/**
 * The fill of trace property values (RTL-395) for traces stored before a property became indexed:
 * it reads the project's raw OTLP exports (`otlp_raw_exports`, so only the window the raw store
 * still holds), computes each span's values as ingest does (`propertyValues`), and fills the
 * spans and the trace summaries that do not have them yet. Then it reads the stored spans of the
 * traces no export in the raw store holds: their `attributes` keep the values of the keys of the
 * project's own and the release (RTL-1775), so a trace older than the raw window fills too.
 *
 * - It walks the project's exports oldest first, `pageSize` at a time, then the older traces
 *   that carry one of the keys, `pageSize` traces at a time.
 * - Dry run by default: it counts the rows it would fill and writes only with `apply`.
 * - Idempotent, so resumable: it adds only a key a row does not hold, so a re-run writes nothing
 *   and a value ingest or the sweep wrote is never replaced.
 * - `received_at` and `updated_at` are kept, so neither the summary sweep nor the scorers' sweep
 *   runs again for these traces.
 */

export type PropertyBackfillDb = Pick<
  ReturnType<typeof getDb>,
  "execute" | "select" | "transaction"
>;

export interface PropertyBackfillOptions {
  projectId: string;
  /**
   * The properties to fill: only those indexed when the fill runs. Absent, every indexed property
   * whose values `properties` holds.
   */
  names?: string[];
  /** Write the values. Absent or false, a dry run: walk and count, write nothing. */
  apply?: boolean;
  /** Stored exports read per batch. */
  pageSize?: number;
  /** Only exports received from then on. Absent, every stored one. */
  since?: Date;
  onBatch?: (progress: PropertyBackfillResult) => void;
}

export interface PropertyBackfillResult {
  /** Trace exports read. */
  exports: number;
  /** Stored exports that no longer decode: skipped. */
  undecodable: number;
  /** Traces older than the raw store read from their stored spans' attributes. */
  storedTraces: number;
  /** Spans filled (or, in a dry run, that `apply` would fill). */
  spans: number;
  /** Summaries filled (or, in a dry run, that `apply` would fill). */
  summaries: number;
  batches: number;
}

interface SpanFill {
  id: string;
  traceId: string;
  values: Readonly<Record<string, string>>;
}

export const PROPERTY_BACKFILL_PAGE_SIZE = 50;

export async function backfillTraceProperties(
  db: PropertyBackfillDb,
  {
    projectId,
    names,
    apply = false,
    pageSize = PROPERTY_BACKFILL_PAGE_SIZE,
    since = new Date(0),
    onBatch,
  }: PropertyBackfillOptions,
): Promise<PropertyBackfillResult> {
  const progress: PropertyBackfillResult = {
    exports: 0,
    undecodable: 0,
    storedTraces: 0,
    spans: 0,
    summaries: 0,
    batches: 0,
  };
  // Only names indexed now: a fill queued before a person stopped (and erased) one writes none of it.
  const indexed = await loadIndexedProperties(projectId, db);
  const filled = storedPropertyNames(names ? names.filter((name) => indexed.has(name)) : indexed);
  if (filled.size === 0) return progress;
  let after: OtlpRawExportBody | undefined;
  for (;;) {
    const page = await readOtlpRawExportPage(db, { projectId, since, after, limit: pageSize });
    if (page.length === 0) break;
    const fills: SpanFill[] = [];
    for (const row of page) {
      if (row.signal !== "traces") continue;
      progress.exports += 1;
      const spans = decodeStoredExport(row);
      if (!spans) {
        progress.undecodable += 1;
        continue;
      }
      const byTrace = new Map(spans.map((span) => [span.spanId, span.traceId]));
      for (const [spanId, values] of propertyValues(spans, filled))
        fills.push({
          id: otelSpanRowId(projectId, { traceId: byTrace.get(spanId) ?? "", spanId }),
          traceId: byTrace.get(spanId) ?? "",
          values,
        });
    }
    // A span resent in two exports: its first values, as ingest keeps the first row.
    const unique = [...new Map(fills.reverse().map((fill) => [fill.id, fill])).values()];
    if (unique.length > 0) {
      // With ClickHouse as the only store, on a stage of the page's traces (`clickhouse-stage.ts`).
      const traces = [...new Set(unique.map((fill) => fill.traceId))];
      await onClickHouseStage(db, staged(projectId, traces), async (on) => {
        progress.spans += await fillSpans(on, projectId, unique, apply);
        progress.summaries += await fillSummaries(on, projectId, unique, apply);
      });
    }
    progress.batches += 1;
    onBatch?.({ ...progress });
    after = page[page.length - 1];
  }
  const keys = [...filled].flatMap((name) => standardProperty(name)?.keys ?? [name]);
  let afterTrace = "";
  for (;;) {
    const { traces, last } = await readOlderTraces(db, {
      projectId,
      since,
      keys,
      afterTrace,
      pageSize,
    });
    if (last === null) return progress;
    progress.storedTraces += traces.length;
    if (traces.length > 0)
      await onClickHouseStage(db, staged(projectId, traces), async (on) => {
        const spans = await readStoredSpans(on, projectId, traces);
        const byTrace = new Map(spans.map((span) => [span.spanId, span.traceId]));
        const fills = [...propertyValues(spans, filled)].map(([spanId, values]) => {
          const traceId = byTrace.get(spanId) ?? "";
          return { id: otelSpanRowId(projectId, { traceId, spanId }), traceId, values };
        });
        if (fills.length > 0) {
          progress.spans += await fillSpans(on, projectId, fills, apply);
          progress.summaries += await fillSummaries(on, projectId, fills, apply);
        }
      });
    progress.batches += 1;
    onBatch?.({ ...progress });
    afterTrace = last;
  }
}

/**
 * The script's arguments as backfill options: `--project <id> [--apply] [--name <name>]...
 * [--since <ISO date>] [--page-size <n>]`. Without `--apply` it is a dry run. `--dry-run` is
 * accepted and changes nothing; with `--apply` it is an error.
 */
export function propertyBackfillOptionsFromArgs(
  argv: readonly string[],
): PropertyBackfillOptions & { apply: boolean; pageSize: number } {
  const values = (flag: string): string[] =>
    argv.flatMap((arg, index) => {
      if (arg !== flag) return [];
      const next = argv[index + 1];
      if (!next || next.startsWith("--")) throw new Error(`${flag} needs a value`);
      return [next];
    });
  const apply = argv.includes("--apply");
  if (apply && argv.includes("--dry-run"))
    throw new Error("--apply and --dry-run cannot go together");
  const [projectId] = values("--project");
  if (!projectId) throw new Error("--project <id> is required");
  const pageSize = Number(values("--page-size")[0] ?? PROPERTY_BACKFILL_PAGE_SIZE);
  if (!Number.isSafeInteger(pageSize) || pageSize <= 0)
    throw new Error("--page-size needs a positive integer");
  const names = values("--name");
  const [since] = values("--since");
  if (since && Number.isNaN(Date.parse(since))) throw new Error("--since needs an ISO date");
  return {
    projectId,
    apply,
    pageSize,
    ...(names.length > 0 ? { names } : {}),
    ...(since ? { since: new Date(since) } : {}),
  };
}

/**
 * The next `pageSize` traces, in trace id order, that no trace export the raw store holds (from
 * `since` on) carries, with a span that carries one of `keys` in `attributes`. The raw pass fills
 * the traces it holds; these are the older ones.
 */
async function readOlderTraces(
  db: PropertyBackfillDb,
  query: {
    projectId: string;
    since: Date;
    keys: readonly string[];
    afterTrace: string;
    pageSize: number;
  },
): Promise<{ traces: string[]; last: string | null }> {
  const client = await onlyReadClient();
  if (client) {
    // The same page from ClickHouse's spans; the traces a raw export holds are left out after.
    const page = (
      await chRows<{ trace_id: string }>(
        client,
        ch`SELECT DISTINCT trace_id FROM spans FINAL
          WHERE is_deleted = 0 AND project_id = ${query.projectId}
            AND trace_id > ${query.afterTrace} AND started_at >= ${query.since}
            AND hasAny(mapKeys(attributes), ${[...query.keys]})
          ORDER BY trace_id
          LIMIT ${raw(String(query.pageSize))}`,
      )
    ).map((row) => row.trace_id);
    if (page.length === 0) return { traces: [], last: null };
    const held = new Set(
      rowsOf<{ trace_id: string }>(
        await db.execute(sql`
          select distinct t.trace_id from otlp_raw_exports r, unnest(r.trace_ids) as t(trace_id)
          where r.project_id = ${query.projectId}::uuid and r.signal = 'traces'
            and r.received_at >= ${query.since.toISOString()}::timestamptz
            and t.trace_id = any(${sql`array[${sql.join(
              page.map((traceId) => sql`${traceId}`),
              sql`, `,
            )}]::text[]`})`),
      ).map((row) => row.trace_id),
    );
    return { traces: page.filter((traceId) => !held.has(traceId)), last: page.at(-1) ?? null };
  }
  const result = await db.execute(sql`
    select distinct trace_id from otel_spans
    where project_id = ${query.projectId}::uuid
      and trace_id > ${query.afterTrace}
      and started_at >= ${query.since.toISOString()}::timestamptz
      and attributes ?| ${sql`array[${sql.join(
        query.keys.map((key) => sql`${key}`),
        sql`, `,
      )}]::text[]`}
      and not exists (
        select 1 from otlp_raw_exports r
        where r.project_id = ${query.projectId}::uuid and r.signal = 'traces'
          and r.received_at >= ${query.since.toISOString()}::timestamptz
          and r.trace_ids @> array[otel_spans.trace_id])
    order by trace_id
    limit ${query.pageSize}`);
  const traces = rowsOf<{ trace_id: string }>(result).map((row) => row.trace_id);
  return { traces, last: traces.at(-1) ?? null };
}

function staged(projectId: string, traces: readonly string[]) {
  return traces.map((traceId) => ({ projectId, traceId }));
}

/** The stored spans of these traces, as the spans `propertyValues` reads: ids and attributes. */
async function readStoredSpans(
  db: PropertyBackfillDb,
  projectId: string,
  traces: readonly string[],
): Promise<DecodedSpan[]> {
  const result = await db.execute(sql`
    select trace_id, span_id, parent_span_id, attributes from otel_spans
    where project_id = ${projectId}::uuid
      and trace_id in (${sql.join(
        traces.map((traceId) => sql`${traceId}`),
        sql`, `,
      )})`);
  return rowsOf<{
    trace_id: string;
    span_id: string;
    parent_span_id: string | null;
    attributes: AttrMap | null;
  }>(result).map((row) => ({
    traceId: row.trace_id,
    spanId: row.span_id,
    parentSpanId: row.parent_span_id,
    name: "",
    kind: 0,
    startUnixMs: 0,
    endUnixMs: 0,
    attributes: row.attributes ?? {},
    events: [],
    statusCode: 0,
    // A span row keeps its resource's keys in `attributes` already.
    resourceAttributes: {},
    scopeName: null,
  }));
}

function decodeStoredExport(row: OtlpRawExportBody): DecodedSpan[] | null {
  try {
    return decodeOtlp(row.contentType, new Uint8Array(gunzipSync(row.body)));
  } catch {
    return null;
  }
}

/** Add the keys a stored span does not hold yet; the count of spans. */
async function fillSpans(
  db: PropertyBackfillDb,
  projectId: string,
  fills: readonly SpanFill[],
  apply: boolean,
): Promise<number> {
  const values = sql.join(
    fills.map(({ id, values }) => sql`(${id}::uuid, ${JSON.stringify(values)}::jsonb)`),
    sql`, `,
  );
  const match = sql`
    where s.id = v.id and s.project_id = ${projectId}::uuid
      and exists (
        select 1 from jsonb_object_keys(v.properties) k
        where not coalesce(s.properties, '{}'::jsonb) ? k)`;
  // clickhouse-only: its caller runs it on a stage (onClickHouseStage).
  const result = apply
    ? await executeAndWrite(
        db,
        spansReader,
        sql`update otel_spans as s
            set properties = v.properties || coalesce(s.properties, '{}'::jsonb)
            from (values ${values}) as v(id, properties)
            ${match}
            returning s.project_id, s.id::text as row_key`,
      )
    : await db.execute(
        sql`select 1 from otel_spans s, (values ${values}) as v(id, properties) ${match}`,
      );
  return rowsOf(result).length;
}

/**
 * Add the keys a summary does not hold yet: the sweep's value over the trace's spans. In a dry
 * run the spans are not filled yet, so each span's new values stand in for theirs.
 */
async function fillSummaries(
  db: PropertyBackfillDb,
  projectId: string,
  fills: readonly SpanFill[],
  apply: boolean,
): Promise<number> {
  const traces = [...new Set(fills.map((fill) => fill.traceId))];
  const changed = sql`changed (project_id, trace_id) as (values ${sql.join(
    traces.map((traceId) => sql`(${projectId}::uuid, ${traceId}::text)`),
    sql`, `,
  )})`;
  const missing = (properties: SQL) => sql`exists (
      select 1 from jsonb_object_keys(${properties}) k where not t.properties ? k)`;
  if (apply) {
    // clickhouse-only: its caller runs it on a stage (onClickHouseStage).
    const result = await executeAndWrite(
      db,
      tracesReader,
      sql`update otel_trace_summaries as t
          set properties = tp.properties || t.properties
          from trace_properties tp
          where t.project_id = tp.project_id and t.trace_id = tp.trace_id
            and ${missing(sql`tp.properties`)}
          returning t.project_id, t.trace_id as row_key`,
      sql`${changed}, ${TRACE_PROPERTIES}`,
    );
    return rowsOf(result).length;
  }
  const keys = sql.join(
    fills.map(({ traceId, values }) => sql`(${traceId}::text, ${JSON.stringify(values)}::jsonb)`),
    sql`, `,
  );
  const result = await db.execute(sql`
    select distinct t.trace_id from otel_trace_summaries t
    join (values ${keys}) as v(trace_id, properties) on v.trace_id = t.trace_id
    where t.project_id = ${projectId}::uuid and ${missing(sql`v.properties`)}`);
  return rowsOf(result).length;
}

function rowsOf<T = unknown>(result: unknown): T[] {
  return (result as { rows: T[] }).rows;
}
