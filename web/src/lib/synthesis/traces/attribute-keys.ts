import { sql } from "drizzle-orm";
import { USER_KEYS } from "@/lib/ingest/otlp/attr-resolve";
import { isContentAttributeKey } from "@/lib/ingest/otlp/content-keys";
import { isCredentialKey } from "@/lib/ingest/otlp-raw/redact";
import { namesContentOrLocation } from "@/lib/ingest/properties/keys";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { getDb } from "@/lib/platform/db/client";
import { sliceWellFormed } from "@/lib/readings/text/well-formed";
import * as fromClickHouse from "./clickhouse/readers";

/**
 * The attribute keys of a project's spans (RP-1118): what `attributes['key']` of RQL can read.
 * Trace properties (`lib/ingest/properties`) list only the keys a project can index, so they leave
 * out `gen_ai.*`, `ratel.*` and the other keys a span row keeps.
 *
 * The read is bounded: it takes the newest `sampleSpans` spans of the window from the index
 * `otel_spans_project_started_trace_idx`, and expands the attributes of those rows only. The cost
 * does not grow with the window or with the size of the project.
 */

export const ATTRIBUTE_KEY_LIMITS = Object.freeze({
  /** The most spans one read expands: the newest of the window. */
  sampleSpans: 5_000,
  /** The most keys one read gives. */
  maxKeys: 200,
  /** The keys of a read that names no limit. */
  defaultKeys: 100,
  /** A longer key is not listed. */
  keyChars: 200,
  /** A longer value is cut. */
  valueChars: 80,
  /** The most values of one key. */
  valuesPerKey: 3,
  /** Postgres stops a read that runs longer. */
  timeoutMs: 5_000,
});

/** Why a key shows no value. */
export type ValuesWithheld =
  /** The key can hold captured text, a credential, a location or a person's identity. */
  | "content"
  /** Fewer than two spans per distinct value: the values are identifiers or free text. */
  | "values_do_not_repeat";

export interface AttributeKey {
  key: string;
  /** The sampled spans that carry the key. */
  spans: number;
  /** The sampled spans that carry the key, by span type (the `type` column of RQL's events). */
  types: Record<string, number>;
  /** The distinct values in the sample, each compared on its first characters. */
  distinctValues: number;
  /** The most frequent values first, as the text `attributes['key']` gives, cut to `valueChars`. */
  values?: string[];
  valuesWithheld?: ValuesWithheld;
}

export interface AttributeKeys {
  /** The spans that were read. Not `complete`: the window holds more spans than the cap. */
  sample: { spans: number; cap: number; complete: boolean };
  /** The most frequent keys first. */
  keys: AttributeKey[];
  /** The sample holds more keys than the limit. */
  truncated: boolean;
}

type KeyRow = fromClickHouse.AttributeKeyRow;

type AttributeKeysDb = Pick<ReturnType<typeof getDb>, "execute">;

/** A key whose name tells of a person: no value of it is shown. */
const PERSON_NAME = /(^|[._-])(end_?user|user|email|phone|customer|account)([._-]|$)/i;
const USER_KEY_SET: ReadonlySet<string> = new Set(USER_KEYS);

/**
 * The keys of the newest spans of `projectId` in the window, with their counts. One statement,
 * filtered on the project: it never reads a row of another project.
 */
export async function listAttributeKeys(
  projectId: string,
  window: { since: Date; until: Date },
  db: AttributeKeysDb = getDb(),
  limits: { sampleSpans?: number; keys?: number } = {},
): Promise<AttributeKeys> {
  const sampleSpans = limits.sampleSpans ?? ATTRIBUTE_KEY_LIMITS.sampleSpans;
  const keyLimit = limits.keys ?? ATTRIBUTE_KEY_LIMITS.defaultKeys;
  const clickHouse = await telemetryReadClient();
  const rows = clickHouse
    ? await fromClickHouse.listAttributeKeyRows(clickHouse, projectId, window, {
        ...ATTRIBUTE_KEY_LIMITS,
        sampleSpans,
        keys: keyLimit,
      })
    : await postgresKeyRows(projectId, window, db, sampleSpans, keyLimit);
  const sampled = Number(rows[0]?.sampled ?? 0);
  const keys = rows.filter((row) => row.key !== null).map(shown);
  return {
    sample: { spans: sampled, cap: sampleSpans, complete: sampled < sampleSpans },
    keys: keys.slice(0, keyLimit),
    truncated: keys.length > keyLimit,
  };
}

async function postgresKeyRows(
  projectId: string,
  window: { since: Date; until: Date },
  db: AttributeKeysDb,
  sampleSpans: number,
  keyLimit: number,
): Promise<KeyRow[]> {
  const result = await db.execute(sql`
    with sample as materialized (
      select
        case
          when span_class = 'llm_call' then 'llm_call'
          when span_class = 'tool' then 'tool_call'
          when span_class = 'ratel_search' then 'search'
          when operation_name in ('invoke_agent', 'create_agent') then 'agent_run'
          else 'other'
        end as type,
        attributes
      from otel_spans
      where project_id = ${projectId}::uuid
        and started_at >= ${window.since.toISOString()}::timestamptz
        and started_at < ${window.until.toISOString()}::timestamptz
      order by started_at desc
      limit ${sampleSpans}
    ),
    pairs as materialized (
      select s.type, a.key, left(a.value #>> '{}', ${ATTRIBUTE_KEY_LIMITS.valueChars + 1}) as value
      from sample s
      cross join lateral jsonb_each(s.attributes) a
      where jsonb_typeof(s.attributes) = 'object'
        and length(a.key) <= ${ATTRIBUTE_KEY_LIMITS.keyChars}
    ),
    keys as (
      select key, count(*)::int as spans, count(distinct value)::int as distinct_values
      from pairs
      group by key
    ),
    types as (
      select key, jsonb_object_agg(type, n) as types
      from (select key, type, count(*)::int as n from pairs group by key, type) by_type
      group by key
    ),
    top_values as (
      select key, jsonb_agg(value order by n desc, value) as top_values
      from (
        select key, value, count(*) as n,
          row_number() over (partition by key order by count(*) desc, value) as rank
        from pairs
        where value is not null
        group by key, value
      ) ranked
      where rank <= ${ATTRIBUTE_KEY_LIMITS.valuesPerKey}
      group by key
    )
    select c.sampled, k.key, k.spans, k.distinct_values, k.types, k.top_values
    from (select count(*)::int as sampled from sample) c
    left join (
      select keys.key, keys.spans, keys.distinct_values, types.types, top_values.top_values
      from keys
      join types using (key)
      left join top_values using (key)
      order by keys.spans desc, keys.key
      limit ${keyLimit + 1}
    ) k on true
    order by k.spans desc nulls last, k.key`);
  return rowsOf<KeyRow>(result);
}

/**
 * Why a key shows no value, or null when its values can be shown. A value is shown only for a key
 * that holds no captured text, credential, location or identity, and only when its values repeat.
 */
export function valuesWithheld(
  key: string,
  counts: { spans: number; distinctValues: number },
): ValuesWithheld | null {
  if (
    isContentAttributeKey(key) ||
    isCredentialKey(key) ||
    namesContentOrLocation(key) ||
    USER_KEY_SET.has(key) ||
    PERSON_NAME.test(key)
  )
    return "content";
  if (counts.distinctValues === 0 || counts.distinctValues * 2 > counts.spans)
    return "values_do_not_repeat";
  return null;
}

function shown(row: KeyRow): AttributeKey {
  const key = row.key ?? "";
  const spans = Number(row.spans ?? 0);
  const distinctValues = Number(row.distinct_values ?? 0);
  const withheld = valuesWithheld(key, { spans, distinctValues });
  return {
    key,
    spans,
    types: sortedTypes(row.types ?? {}),
    distinctValues,
    ...(withheld ? { valuesWithheld: withheld } : { values: (row.top_values ?? []).map(cut) }),
  };
}

/** The types in name order: the same answer on each call. */
function sortedTypes(types: Record<string, number>): Record<string, number> {
  return Object.fromEntries(
    Object.entries(types)
      .map(([type, n]) => [type, Number(n)] as const)
      .sort(([a], [b]) => a.localeCompare(b)),
  );
}

function cut(value: string): string {
  return value.length <= ATTRIBUTE_KEY_LIMITS.valueChars
    ? value
    : `${sliceWellFormed(value, ATTRIBUTE_KEY_LIMITS.valueChars)}…`;
}

function rowsOf<T>(result: unknown): T[] {
  return ((result as { rows?: T[] }).rows ?? result) as T[];
}
