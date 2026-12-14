import { type SQL, sql } from "drizzle-orm";
import { onlyReadClient } from "@/lib/platform/clickhouse/only";
import type { getDb } from "@/lib/platform/db/client";
import { withStatementTimeout } from "@/lib/platform/db/statement-timeout";
import { previewRows } from "./clickhouse-reads";

/**
 * What a session mapping would do, read from the spans a project stored in the last days: how many
 * traces have one of the keys, the sessions they would make, and the sessions the same traces have
 * now. Counts only: no value leaves this module. It reads, and changes nothing.
 *
 * Bounded: it takes the traces of the newest spans of the window, then at most
 * {@link PREVIEW_LIMITS}`.spans` spans of them, under a statement timeout.
 */

export const PREVIEW_DAYS = 7;
export const PREVIEW_LIMITS = {
  /** The newest spans that choose the traces. An index-only read. */
  recentSpans: 20_000,
  traces: 500,
  /** The spans whose attributes are read. */
  spans: 20_000,
  timeoutMs: 8_000,
} as const;

/** Below this many traces with the key, the shape of the sessions says nothing yet. */
const MIN_TRACES = 5;
/** "Nearly each" and "nearly all". */
const NEARLY = 0.9;
/**
 * What a mask leaves of a value (`ingest/pii/mask.ts`): a label (`[EMAIL]`) or starred characters.
 * Not a hashed token (`[EMAIL_3f9a1c]`), which is one for each value.
 */
export const MASK = String.raw`\[(?![A-Z0-9_]+_[0-9a-f]{6,16}\])[A-Z][A-Z0-9_]*\]|\*`;
/** A key on fewer of the traces than this leaves most of them as they are. */
const FEW = 0.5;

/** One trace of the sample. */
export interface PreviewTrace {
  /** The id the mapping would give it: cut, as ingest cuts it. Null when no span has a key. */
  mapped: string | null;
  /** The different ids that its spans give under the best key. */
  values: number;
  /** For each key of the mapping, in its order: whether a span of the trace has it. */
  seen: readonly boolean[];
  /** The session id it has now. */
  current: string | null;
  /** `mapped` is text that PII Redaction left, not an id: two ids can have the same mask. */
  masked: boolean;
}

/** One key of the mapping, and how many of the traces have it. */
export interface PreviewKey {
  key: string;
  traces: number;
  /** Of the traces read, in [0, 1]. */
  share: number;
}

export interface PreviewSessions {
  /** Traces with a session id. */
  traces: number;
  /** Of the traces read, in [0, 1]. */
  share: number;
  sessions: number;
  tracesPerSession: { average: number; largest: number };
}

export type PreviewWarningCode =
  | "key_not_seen"
  | "few_traces"
  | "one_trace_per_session"
  | "one_session"
  | "several_values"
  | "masked_values"
  | "not_checked";

export interface PreviewWarning {
  code: PreviewWarningCode;
  message: string;
}

export interface SessionPreview {
  window: { from: string; to: string };
  tracesRead: number;
  /** The window holds more traces or spans than were read. */
  sampled: boolean;
  keys: PreviewKey[];
  mapped: PreviewSessions;
  current: PreviewSessions;
  /** Traces that have a session id now and would get a different one. */
  tracesWithAnotherSession: number;
  /** Traces that have no session id now and would get one. */
  tracesWithANewSession: number;
  warnings: PreviewWarning[];
}

export interface PreviewOptions {
  db?: ReturnType<typeof getDb>;
  now?: Date;
  limits?: Partial<Record<keyof typeof PREVIEW_LIMITS, number>>;
}

export async function previewSessionKeys(
  projectId: string,
  keys: readonly string[],
  { db, now = new Date(), limits: over }: PreviewOptions = {},
): Promise<SessionPreview> {
  const limits = { ...PREVIEW_LIMITS, ...over };
  const from = new Date(now.getTime() - PREVIEW_DAYS * 86_400_000);
  const client = await onlyReadClient();
  if (client) {
    const { rows, sampled } = await previewRows(client, projectId, keys, { from, to: now }, limits);
    return {
      window: { from: from.toISOString(), to: now.toISOString() },
      ...summarizePreview(keys, rows, sampled),
    };
  }
  const result = await withStatementTimeout(
    (tx) => tx.execute(previewQuery(projectId, keys, { from, to: now }, limits)),
    {
      operation: "attribute_mapping_preview",
      timeoutMs: limits.timeoutMs,
      ...(db ? { db } : {}),
    },
  );
  const rows = rowsOf<{
    mapped: string | null;
    values: number;
    seen: boolean[];
    current: string | null;
    masked: boolean;
    sampled: boolean;
  }>(result);
  return {
    window: { from: from.toISOString(), to: now.toISOString() },
    ...summarizePreview(
      keys,
      rows.map((row) => ({ ...row, values: Number(row.values) })),
      rows[0]?.sampled === true,
    ),
  };
}

/** The figures and the warnings of a sample. Pure. */
export function summarizePreview(
  keys: readonly string[],
  traces: readonly PreviewTrace[],
  sampled: boolean,
): Omit<SessionPreview, "window"> {
  const perKey = keys.map((key, rank): PreviewKey => {
    const n = traces.filter((trace) => trace.seen[rank]).length;
    return { key, traces: n, share: share(n, traces.length) };
  });
  const mapped = sessionsOf(traces.map((trace) => trace.mapped));
  const current = sessionsOf(traces.map((trace) => trace.current));
  const several = traces.filter((trace) => trace.values > 1).length;
  const masked = traces.filter((trace) => trace.masked).length;
  const changed = traces.filter((trace) => trace.mapped !== null && trace.mapped !== trace.current);
  const warnings: PreviewWarning[] = [];
  const warn = (code: PreviewWarningCode, message: string) => warnings.push({ code, message });
  for (const { key } of perKey.filter((item) => item.traces === 0))
    warn(
      "key_not_seen",
      `No stored span of the last ${PREVIEW_DAYS} days has the key ${key}. Make sure that the name is correct and that the spans carry it.`,
    );
  if (mapped.traces > 0 && mapped.share < FEW)
    warn(
      "few_traces",
      `Only ${mapped.traces} of the ${traces.length} traces have a key of the mapping. Ratel reads the standard keys for the other traces.`,
    );
  if (masked > 0)
    warn(
      "masked_values",
      `PII Redaction masked the value of the key in ${masked} of the ${mapped.traces} traces that have it. Two different ids can have the same mask, so the number of sessions is not reliable. In new traces, each different id gets its own token.`,
    );
  // A mask hides how many ids there are: nothing more to say about the shape of the sessions.
  else if (mapped.traces >= MIN_TRACES && mapped.sessions / mapped.traces >= NEARLY)
    warn(
      "one_trace_per_session",
      "Nearly each trace would be its own session. The key looks like an id of a request, not of a session.",
    );
  else if (mapped.traces >= MIN_TRACES && mapped.tracesPerSession.largest / mapped.traces >= NEARLY)
    warn(
      "one_session",
      "Nearly all the traces would be in one session. The key looks like a constant, not an id of a session.",
    );
  if (several > 0)
    warn(
      "several_values",
      `${several} traces have more than one value of the key. Ratel puts each of these traces in one session.`,
    );
  return {
    tracesRead: traces.length,
    sampled,
    keys: perKey,
    mapped,
    current,
    tracesWithAnotherSession: changed.filter((trace) => trace.current !== null).length,
    tracesWithANewSession: changed.filter((trace) => trace.current === null).length,
    warnings,
  };
}

function sessionsOf(ids: readonly (string | null)[]): PreviewSessions {
  const traces = new Map<string, number>();
  for (const id of ids) if (id !== null) traces.set(id, (traces.get(id) ?? 0) + 1);
  const named = [...traces.values()].reduce((sum, n) => sum + n, 0);
  return {
    traces: named,
    share: share(named, ids.length),
    sessions: traces.size,
    tracesPerSession: {
      average: share(named, traces.size),
      largest: Math.max(0, ...traces.values()),
    },
  };
}

/**
 * One row per trace. The value of a trace is the one ingest would choose: the first key of the
 * mapping that a span has, the root's value first, then the first in start order. The keys read are
 * the scalar attributes that spans store (`isKeptAttributeKey`), the resource's included.
 */
function previewQuery(
  projectId: string,
  keys: readonly string[],
  window: { from: Date; to: Date },
  limits: { recentSpans: number; traces: number; spans: number },
): SQL {
  const names = sql.join(
    keys.map((key, rank) => sql`(${rank}::int, ${key}::text)`),
    sql`, `,
  );
  const seen = sql.join(
    keys.map((_, rank) => sql`coalesce(bool_or(${rank}::int = any(s.ranks)), false)`),
    sql`, `,
  );
  const canonical = sql.raw("(s.parent_span_id is null) desc, s.started_at, s.span_id");
  return sql`
    with keys (rank, key) as (values ${names}),
    recent as (
      select trace_id, started_at from otel_spans
      where project_id = ${projectId}::uuid
        and started_at >= ${window.from.toISOString()}::timestamptz
        and started_at <= ${window.to.toISOString()}::timestamptz
      order by started_at desc
      limit ${limits.recentSpans + 1}
    ),
    traces as (
      select trace_id, max(started_at) as last from recent group by trace_id
      order by last desc limit ${limits.traces + 1}
    ),
    read as (
      select s.trace_id, s.parent_span_id, s.started_at, s.span_id, s.session_id,
        s.session_key_rank, v.ranks, v.ranks[1] as rank, v.value
      from (select trace_id from traces order by last desc limit ${limits.traces}) t
      join otel_spans s on s.project_id = ${projectId}::uuid and s.trace_id = t.trace_id
      left join lateral (
        select array_agg(k.rank order by k.rank) as ranks,
          (array_agg(left(btrim(s.attributes ->> k.key), 256) order by k.rank))[1] as value
        from keys k
        where jsonb_typeof(s.attributes -> k.key) in ('string', 'number', 'boolean')
          and btrim(s.attributes ->> k.key) <> ''
      ) v on true
      limit ${limits.spans + 1}
    ),
    ranked as (
      select r.*, min(r.rank) over (partition by r.trace_id) as best from read r
    )
    select
      (array_agg(s.value order by ${canonical}) filter (where s.rank = s.best))[1] as mapped,
      coalesce((array_agg(s.value ~ ${MASK} order by ${canonical})
        filter (where s.rank = s.best))[1], false) as masked,
      count(distinct s.value) filter (where s.rank = s.best)::int as "values",
      array[${seen}] as seen,
      (array_agg(s.session_id order by s.session_key_rank nulls last, ${canonical})
        filter (where s.session_id is not null))[1] as current,
      (select count(*) from recent) > ${limits.recentSpans}
        or (select count(*) from traces) > ${limits.traces}
        or (select count(*) from read) > ${limits.spans} as sampled
    from ranked s
    group by s.trace_id`;
}

/** `part / whole` with two decimals, and 0 for nothing. */
function share(part: number, whole: number): number {
  return whole === 0 ? 0 : Math.round((part / whole) * 100) / 100;
}

function rowsOf<T>(result: unknown): T[] {
  return (result as { rows?: T[] }).rows ?? (result as T[]);
}
