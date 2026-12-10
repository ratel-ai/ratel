import { and, asc, eq, lt, sql } from "drizzle-orm";
import { GEO_COUNTRY_KEY, GEO_REGION_KEY } from "@/lib/ingest/geo/locate";
import { otelSpans } from "@/lib/ingest/otlp/schema";
import { getDb } from "@/lib/platform/db/client";
import { lastModelCallFailedSql, rootFailedSql } from "@/lib/synthesis/traces/run-status-sql";
import { traceSummaryCursor } from "@/lib/synthesis/traces/schema";

/**
 * The sweep only ever works inside its own transaction, so the injectable
 * surface is just `transaction` — everything else runs on the handed-out `tx`.
 */
export type TraceSummaryRefreshDb = Pick<ReturnType<typeof getDb>, "transaction">;

type SweepTransaction = Parameters<Parameters<TraceSummaryRefreshDb["transaction"]>[0]>[0];

/** Runs a recompute: the sweep's transaction, or a writer's own (re-pricing). */
export type TraceSummaryExecutor = Pick<SweepTransaction, "execute">;

export interface ChangedTrace {
  projectId: string;
  traceId: string;
}

interface SweepCursor {
  /** Postgres text at full precision: a Date would drop the microseconds and re-read spans. */
  receivedAt: string;
  spanRowId: string;
}

interface BatchOutcome {
  spansScanned: number;
  tracesRecomputed: number;
}

export interface RefreshTraceSummariesOptions {
  /** Spans folded in per transaction. */
  batchSize?: number;
  /** Wall-clock the whole sweep may spend before yielding to the next tick. */
  timeBudgetMs?: number;
  /** How far behind `now()` the cursor stays; see `TRACE_SUMMARY_VISIBILITY_LAG_MS`. */
  visibilityLagMs?: number;
  now?: () => number;
}

export interface TraceSummaryRefreshResult {
  spansScanned: number;
  tracesRecomputed: number;
  batches: number;
  /** The sweep reached the end of the visible span stream. */
  caughtUp: boolean;
  /** Another tick held the advisory lock, so this one deliberately did nothing. */
  lockContended: boolean;
}

/** Constant key of the single `trace_summary_cursor` row. */
export const TRACE_SUMMARY_CURSOR_ID = "otel_spans";
export const TRACE_SUMMARY_REFRESH_BATCH_SIZE = 5_000;
/** Leaves the 1-minute drain tick ample headroom under `maxDuration = 300`. */
export const TRACE_SUMMARY_REFRESH_TIME_BUDGET_MS = 25_000;
/**
 * Floor for how far behind the watermark stays; see `settledBefore` for the
 * exact bound this backstops. Costs the KPIs this much staleness, nothing else.
 */
export const TRACE_SUMMARY_VISIBILITY_LAG_MS = 5_000;
/** Bounds one recompute statement's VALUES list (mirrors the span insert chunk). */
const TRACE_SUMMARY_RECOMPUTE_CHUNK_SIZE = 500;
/** Arbitrary but stable; only this sweep takes it. */
const TRACE_SUMMARY_ADVISORY_LOCK_KEY = 823_100_023;
/**
 * A tool span's tool name, as the runs list shows it (`listRunTools` with
 * `toolNameFromSpanName`): `gen_ai.tool.name`, else the span name without its
 * "execute_tool " operation prefix or "tool." namespace.
 * Reads the span row aliased `s`.
 */
export const TOOL_NAME = sql.raw(`btrim(regexp_replace(regexp_replace(
  btrim(case when left(s.name, 13) = 'execute_tool ' then s.name
    else coalesce(nullif(btrim(s.attributes ->> 'gen_ai.tool.name'), ''), s.name) end),
  '^(?:chat|text_completion|generate_content|embeddings|execute_tool|invoke_agent|create_agent)\\s+(\\S.*)$', '\\1'),
  '^tool\\.(.+)$', '\\1'))`);
/** The codes ingest marked a span with (`lib/ingest/geo/locate`); anything else is no code. */
const GEO_COUNTRY = sql.raw(`(s.attributes ->> '${GEO_COUNTRY_KEY}')`);
const GEO_REGION = sql.raw(`(s.attributes ->> '${GEO_REGION_KEY}')`);
const LOCATED = sql`${GEO_COUNTRY} ~ '^[A-Z]{2}$'`;
/** The order the canonical representative is chosen in: its location is the trace's. */
const CANONICAL = sql.raw("(s.parent_span_id is null) desc, s.started_at, s.span_id");
/**
 * A trace's session and end user (RTL-321): the first non-null value of its
 * spans in canonical order. A session that a key of the project's own mapping gave comes before
 * any other one (ADR-0024). Aggregates over the span rows aliased `s`.
 */
export const TRACE_SESSION_ID = sql`(array_agg(s.session_id order by s.session_key_rank nulls last, ${CANONICAL})
          filter (where s.session_id is not null))[1]`;
export const TRACE_END_USER_ID = sql`(array_agg(s.end_user_id order by ${CANONICAL})
          filter (where s.end_user_id is not null))[1]`;
/**
 * The CTE `trace_properties`: each trace's trace property values (RTL-395), per key the first
 * span value in canonical order, so the root's value wins. Reads the traces of the CTE
 * `changed (project_id, trace_id)`.
 */
export const TRACE_PROPERTIES = sql`trace_properties as (
      select p.project_id, p.trace_id, jsonb_object_agg(p.key, p.value) as properties
      from (
        select distinct on (s.project_id, s.trace_id, e.key) s.project_id, s.trace_id, e.key, e.value
        from otel_spans s
        join changed c on c.project_id = s.project_id and c.trace_id = s.trace_id
        cross join lateral jsonb_each(s.properties) e
        where s.properties is not null
        order by s.project_id, s.trace_id, e.key, ${CANONICAL}
      ) p
      group by p.project_id, p.trace_id
    )`;
/**
 * A model call (RP-1803): an `llm_call` span that carries a model or tokens. Ingest now stores a
 * cost-only wrapper as `other` (the anchor rule of RP-1793), but rows stored before that keep
 * `llm_call` with no model and no tokens. Reads the span row aliased `s`.
 */
const MODEL_CALL_SQL = `(s.span_class = 'llm_call' and (
  nullif(btrim(s.model), '') is not null or s.input_tokens is not null or s.output_tokens is not null))`;
const MODEL_CALL = sql.raw(MODEL_CALL_SQL);
/**
 * A model call's finish reason (RP-1806): the first of `gen_ai.response.finish_reasons` (an array,
 * or a string from a lax sender), lower case, with the aliases `reconstruct.ts` maps made the same
 * word. Reads the span row aliased `s`.
 */
const FIRST_FINISH_REASON = `lower(btrim(case jsonb_typeof(s.attributes -> 'gen_ai.response.finish_reasons')
      when 'array' then s.attributes -> 'gen_ai.response.finish_reasons' ->> 0
      else s.attributes ->> 'gen_ai.response.finish_reasons' end))`;
const FINISH_REASON = sql.raw(`(case ${FIRST_FINISH_REASON}
    when 'tool_calls' then 'tool_call'
    when 'function_call' then 'tool_call'
    when 'max_tokens' then 'length'
    when 'end_turn' then 'stop'
    when 'stop_sequence' then 'stop'
    else nullif(${FIRST_FINISH_REASON}, '') end)`);
/**
 * The CTE `run_gaps` (RP-1803): per trace, the time in the root's window that no model or tool
 * span covers (`idle_ms`) and the longest such gap (`max_gap_ms`). Work spans are clipped to the
 * root's window and merged in start order: a span's gap is how far it starts after the latest end
 * so far. The lead (root start to first work) and the tail (last work to root end) are gaps too.
 * A trace with no work span has no row. Reads `representatives` and `changed`.
 */
const RUN_GAPS = sql.raw(`work as (
      select s.project_id, s.trace_id, s.span_id,
        greatest(s.started_at, r.started_at) as work_start,
        least(s.ended_at, r.started_at + r.duration_ms * interval '1 millisecond') as work_end,
        r.started_at as run_start,
        r.started_at + r.duration_ms * interval '1 millisecond' as run_end
      from otel_spans s
      join representatives r on r.project_id = s.project_id and r.trace_id = s.trace_id
      where s.span_class = 'tool' or ${MODEL_CALL_SQL}
    ),
    work_steps as (
      select w.*,
        max(w.work_end) over (
          partition by w.project_id, w.trace_id
          order by w.work_start, w.work_end, w.span_id
          rows between unbounded preceding and 1 preceding
        ) as prior_end
      from work w
      -- A span wholly outside the root's window clips to nothing.
      where w.work_end >= w.work_start
    ),
    work_bounds as (
      select project_id, trace_id,
        coalesce(sum(greatest(0, extract(epoch from (work_start - prior_end)) * 1000)), 0) as inner_idle_ms,
        coalesce(max(greatest(0, extract(epoch from (work_start - prior_end)) * 1000)), 0) as inner_max_ms,
        greatest(0, extract(epoch from (min(work_start) - min(run_start))) * 1000) as lead_ms,
        greatest(0, extract(epoch from (min(run_end) - max(work_end))) * 1000) as tail_ms
      from work_steps
      group by project_id, trace_id
    ),
    run_gaps as (
      select project_id, trace_id,
        (inner_idle_ms + lead_ms + tail_ms)::double precision as idle_ms,
        greatest(inner_max_ms, lead_ms, tail_ms)::double precision as max_gap_ms
      from work_bounds
    )`);
const EPOCH = "1970-01-01 00:00:00+00";
const NIL_UUID = "00000000-0000-0000-0000-000000000000";
const MAX_INTERVAL_MS = 2_000_000_000;

/**
 * Fold newly-received spans into the `otel_trace_summaries` silver table.
 *
 * Runs off a `(received_at, id)` watermark over `otel_spans_received_at_idx`:
 * each batch collects the traces touched by the next span slice and recomputes
 * those traces **in full**, then advances the cursor in the same transaction.
 * Full recompute (rather than an additive upsert) is what makes the sweep
 * idempotent — a replayed or overlapping tick reproduces the same row instead of
 * double-counting into it — and self-healing after any gap.
 *
 * Because the cursor starts at the epoch, this same code path *is* the backfill:
 * early ticks drain retained history under the time budget, then it tails
 * ingest. There is no separate backfill mode and no activation cutover.
 *
 * Nothing here touches the OTLP ingest path, and the read path stays behind
 * `cloud-trace-rollups`, so a broken sweep can only make KPIs stale.
 */
export async function refreshTraceSummaries(
  options: RefreshTraceSummariesOptions = {},
  db: TraceSummaryRefreshDb = getDb(),
): Promise<TraceSummaryRefreshResult> {
  const batchSize = boundedCount(options.batchSize, TRACE_SUMMARY_REFRESH_BATCH_SIZE);
  const timeBudgetMs = boundedCount(options.timeBudgetMs, TRACE_SUMMARY_REFRESH_TIME_BUDGET_MS);
  const visibilityLagMs = boundedLagMs(options.visibilityLagMs);
  const now = options.now ?? Date.now;
  const startedAt = now();
  const result: TraceSummaryRefreshResult = {
    spansScanned: 0,
    tracesRecomputed: 0,
    batches: 0,
    caughtUp: false,
    lockContended: false,
  };

  while (now() - startedAt < timeBudgetMs) {
    const batch = await db.transaction((tx) => sweepOneBatch(tx, batchSize, visibilityLagMs));
    // An overlapping tick owns the stream; duplicating its work would be
    // harmless but wasteful, so stand down until the next minute.
    if (batch === null) {
      result.lockContended = true;
      return result;
    }
    if (batch.spansScanned === 0) {
      result.caughtUp = true;
      return result;
    }
    result.spansScanned += batch.spansScanned;
    result.tracesRecomputed += batch.tracesRecomputed;
    result.batches += 1;
  }

  return result;
}

/**
 * Recompute the summaries of these traces in full, a chunk per statement, and
 * return how many distinct traces that was. The sweep only sees spans by
 * `received_at`, so a writer that changes stored spans in place (re-pricing)
 * calls this itself, on the transaction of its write.
 */
export async function recomputeTraceSummaries(
  db: TraceSummaryExecutor,
  traces: ReadonlyArray<ChangedTrace>,
): Promise<number> {
  const changed = distinctTraces(traces);
  for (let offset = 0; offset < changed.length; offset += TRACE_SUMMARY_RECOMPUTE_CHUNK_SIZE) {
    await recomputeSummaries(
      db,
      changed.slice(offset, offset + TRACE_SUMMARY_RECOMPUTE_CHUNK_SIZE),
    );
  }
  return changed.length;
}

/** One transaction: claim the lock, read a span slice, recompute, advance. */
async function sweepOneBatch(
  tx: SweepTransaction,
  batchSize: number,
  visibilityLagMs: number,
): Promise<BatchOutcome | null> {
  if (!(await tryAdvisoryLock(tx))) return null;

  const cursor = await readCursor(tx);
  const spans = await tx
    .select({
      id: otelSpans.id,
      projectId: otelSpans.projectId,
      traceId: otelSpans.traceId,
      // Unmapped, so the driver's text comes back with its microseconds.
      receivedAt: sql<string>`${otelSpans.receivedAt}`,
    })
    .from(otelSpans)
    .where(
      and(
        // Row-wise comparison so the walk stays on (received_at, id).
        sql`(${otelSpans.receivedAt}, ${otelSpans.id}) > (${cursor.receivedAt}::timestamptz, ${cursor.spanRowId}::uuid)`,
        lt(otelSpans.receivedAt, settledBefore(visibilityLagMs)),
      ),
    )
    .orderBy(asc(otelSpans.receivedAt), asc(otelSpans.id))
    .limit(batchSize);
  if (spans.length === 0) return { spansScanned: 0, tracesRecomputed: 0 };

  const changed = await recomputeTraceSummaries(tx, spans);
  const last = spans[spans.length - 1]!;
  await advanceCursor(tx, { receivedAt: last.receivedAt, spanRowId: last.id });

  return { spansScanned: spans.length, tracesRecomputed: changed };
}

/**
 * Replace each changed trace's summary from scratch in a single statement: the
 * canonical whole-trace representative (riding
 * `otel_spans_project_trace_root_idx`) joined to that trace's own aggregates.
 */
async function recomputeSummaries(tx: TraceSummaryExecutor, traces: ChangedTrace[]): Promise<void> {
  const changed = sql.join(
    traces.map((trace) => sql`(${trace.projectId}::uuid, ${trace.traceId}::text)`),
    sql`, `,
  );
  await tx.execute(sql`
    with changed (project_id, trace_id) as (values ${changed}),
    representatives as (
      select distinct on (s.project_id, s.trace_id)
        s.project_id, s.trace_id, s.started_at, s.duration_ms,
        (s.status_code = 2) as root_error,
        ${rootFailedSql(sql`s.status_code`, sql`s.attributes`)} as root_failed,
        nullif(btrim(s.service_name), '') as service_name,
        nullif(btrim(coalesce(
          s.attributes ->> 'deployment.environment.name',
          s.attributes ->> 'deployment.environment'
        )), '') as environment
      from otel_spans s
      join changed c
        on c.project_id = s.project_id and c.trace_id = s.trace_id
      order by
        s.project_id,
        s.trace_id,
        (s.parent_span_id is null) desc,
        s.started_at,
        s.span_id
    ),
    aggregates as (
      select
        s.project_id,
        s.trace_id,
        bool_or(s.status_code = 2) as has_error,
        ${lastModelCallFailedSql({
          statusCode: sql`s.status_code`,
          spanClass: sql`s.span_class`,
          startedAt: sql`s.started_at`,
          spanId: sql`s.span_id`,
        })} as last_model_call_failed,
        coalesce(sum(s.input_tokens), 0)::bigint as input_tokens,
        coalesce(sum(s.output_tokens), 0)::bigint as output_tokens,
        coalesce(sum(s.cost_usd), 0)::numeric(18, 6) as cost_usd,
        max(s.received_at) as spans_max_received_at,
        coalesce(
          array_agg(distinct btrim(s.model) order by btrim(s.model))
            filter (where btrim(s.model) <> ''),
          '{}'
        ) as models,
        coalesce(
          array_agg(distinct ${TOOL_NAME} order by ${TOOL_NAME})
            filter (where s.span_class = 'tool' and ${TOOL_NAME} <> ''),
          '{}'
        ) as tools,
        coalesce(
          array_agg(distinct s.agent_key order by s.agent_key) filter (where s.agent_key is not null),
          '{}'
        ) as agents,
        coalesce(
          array_agg(distinct s.mcp_server order by s.mcp_server) filter (where s.mcp_server is not null),
          '{}'
        ) as mcp_servers,
        (array_agg(${GEO_COUNTRY} order by ${CANONICAL})
          filter (where ${LOCATED}))[1] as geo_country,
        (array_agg(${GEO_REGION} order by ${CANONICAL})
          filter (where ${LOCATED}))[1] as geo_region,
        ${TRACE_SESSION_ID} as session_id,
        ${TRACE_END_USER_ID} as end_user_id,
        count(*) filter (where s.span_class = 'tool')::int as tool_calls,
        count(*) filter (where ${MODEL_CALL})::int as llm_calls,
        (array_agg(s.input_tokens order by s.started_at, s.span_id)
          filter (where ${MODEL_CALL}))[1] as first_input_tokens,
        (array_agg(${FINISH_REASON} order by s.started_at desc, s.span_id desc)
          filter (where ${MODEL_CALL} and ${FINISH_REASON} is not null))[1] as finish_reason,
        max(s.ttft_ms) filter (where ${MODEL_CALL}) as ttft_ms
      from otel_spans s
      join changed c
        on c.project_id = s.project_id and c.trace_id = s.trace_id
      group by s.project_id, s.trace_id
    ),
    ${TRACE_PROPERTIES},
    ${RUN_GAPS}
    insert into otel_trace_summaries (
      project_id, trace_id, started_at, duration_ms, has_error,
      input_tokens, output_tokens, cost_usd, spans_max_received_at, updated_at,
      models, tools, service_name, environment, agents, mcp_servers, root_error, geo_country, geo_region,
      session_id, end_user_id, properties,
      tool_calls, llm_calls, first_input_tokens, idle_ms, max_gap_ms, finish_reason,
      ttft_ms, run_failed
    )
    select
      r.project_id,
      r.trace_id,
      r.started_at,
      r.duration_ms,
      a.has_error,
      a.input_tokens,
      a.output_tokens,
      a.cost_usd,
      a.spans_max_received_at,
      now(),
      a.models,
      a.tools,
      r.service_name,
      r.environment,
      a.agents,
      a.mcp_servers,
      r.root_error,
      a.geo_country,
      a.geo_region,
      a.session_id,
      a.end_user_id,
      coalesce(tp.properties, '{}'::jsonb),
      a.tool_calls,
      a.llm_calls,
      a.first_input_tokens,
      g.idle_ms,
      g.max_gap_ms,
      a.finish_reason,
      a.ttft_ms,
      (r.root_failed or a.last_model_call_failed)
    from representatives r
    join aggregates a
      on a.project_id = r.project_id and a.trace_id = r.trace_id
    left join trace_properties tp
      on tp.project_id = r.project_id and tp.trace_id = r.trace_id
    left join run_gaps g
      on g.project_id = r.project_id and g.trace_id = r.trace_id
    on conflict (project_id, trace_id) do update set
      started_at = excluded.started_at,
      duration_ms = excluded.duration_ms,
      has_error = excluded.has_error,
      input_tokens = excluded.input_tokens,
      output_tokens = excluded.output_tokens,
      cost_usd = excluded.cost_usd,
      spans_max_received_at = excluded.spans_max_received_at,
      updated_at = excluded.updated_at,
      models = excluded.models,
      tools = excluded.tools,
      service_name = excluded.service_name,
      environment = excluded.environment,
      agents = excluded.agents,
      mcp_servers = excluded.mcp_servers,
      root_error = excluded.root_error,
      geo_country = excluded.geo_country,
      geo_region = excluded.geo_region,
      session_id = excluded.session_id,
      end_user_id = excluded.end_user_id,
      properties = excluded.properties,
      tool_calls = excluded.tool_calls,
      llm_calls = excluded.llm_calls,
      first_input_tokens = excluded.first_input_tokens,
      idle_ms = excluded.idle_ms,
      max_gap_ms = excluded.max_gap_ms,
      finish_reason = excluded.finish_reason,
      ttft_ms = excluded.ttft_ms,
      run_failed = excluded.run_failed
  `);
}

/**
 * Transaction-scoped so it can never be leaked by a crash. Correctness does not
 * depend on it — the recompute is idempotent — it only stops two ticks from
 * redoing the same batch.
 */
async function tryAdvisoryLock(tx: SweepTransaction): Promise<boolean> {
  const result = await tx.execute(
    sql`select pg_try_advisory_xact_lock(${TRACE_SUMMARY_ADVISORY_LOCK_KEY}::bigint) as locked`,
  );
  const [row] = (result as unknown as { rows?: Array<{ locked?: unknown }> }).rows ?? [];
  return row?.locked === true;
}

/** The watermark, or the epoch when the sweep has never run (so it backfills). */
async function readCursor(tx: SweepTransaction): Promise<SweepCursor> {
  const [row] = await tx
    .select({
      receivedAt: traceSummaryCursor.receivedAt,
      spanRowId: traceSummaryCursor.spanRowId,
    })
    .from(traceSummaryCursor)
    .where(eq(traceSummaryCursor.id, TRACE_SUMMARY_CURSOR_ID));

  return row ?? { receivedAt: EPOCH, spanRowId: NIL_UUID };
}

async function advanceCursor(tx: SweepTransaction, cursor: SweepCursor): Promise<void> {
  await tx
    .insert(traceSummaryCursor)
    .values({ id: TRACE_SUMMARY_CURSOR_ID, ...cursor })
    .onConflictDoUpdate({
      target: traceSummaryCursor.id,
      set: { ...cursor, updatedAt: sql`now()` },
    });
}

function distinctTraces(spans: ReadonlyArray<ChangedTrace>): ChangedTrace[] {
  const byKey = new Map<string, ChangedTrace>();
  for (const { projectId, traceId } of spans) {
    const key = `${projectId}�${traceId}`;
    if (!byKey.has(key)) byKey.set(key, { projectId, traceId });
  }
  return [...byKey.values()];
}

/**
 * The newest receipt time this sweep may consume — the crux of never losing a
 * span.
 *
 * `received_at` defaults to `now()`, which Postgres evaluates at *transaction
 * start*, and `insertOtelSpans` wraps a whole export in one transaction. So a
 * slow export commits rows stamped with its `BEGIN`, which a watermark that had
 * meanwhile advanced past that instant would skip permanently — a fixed lag only
 * narrows that window to "exports slower than the lag", it does not close it.
 *
 * The oldest in-flight transaction's `xact_start` closes it exactly: nothing
 * still uncommitted anywhere can later produce a row older than that. Our own
 * transaction is in that set and its `xact_start` *is* `now()`, so the clamp
 * only ever tightens, never loosens.
 *
 * The lag stays as the floor for the one case the clamp can't see: if the app's
 * role ever loses visibility of other backends' `xact_start` (it has it today —
 * every connection uses the same role), those rows read NULL and drop out of the
 * `min`, leaving the lag as the bound.
 */
export function settledBefore(visibilityLagMs: number) {
  // Lag inlined rather than bound: an integer we just validated, and a literal
  // keeps the interval's type unambiguous.
  return sql`least(
    now() - ${sql.raw(String(visibilityLagMs))} * interval '1 millisecond',
    coalesce(
      (
        select min(activity.xact_start)
        from pg_stat_activity as activity
        where activity.datname = current_database()
          and activity.xact_start is not null
      ),
      now()
    )
  )`;
}

function boundedCount(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

function boundedLagMs(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) {
    return TRACE_SUMMARY_VISIBILITY_LAG_MS;
  }
  return Math.min(MAX_INTERVAL_MS, Math.max(0, Math.trunc(value)));
}
