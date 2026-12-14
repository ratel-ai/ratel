import type { ClickHouseClient } from "@clickhouse/client";
import { inArray } from "drizzle-orm";
import { traceTurnSteps } from "@/lib/ledger/schema";
import {
  type ChSql,
  ch,
  chRows,
  fromChDateTime,
  join,
  param,
  raw,
} from "@/lib/platform/clickhouse/read-sql";
import type { getDb } from "@/lib/platform/db/client";

/**
 * The ClickHouse side of the readings' trace-event reads (ADR-0025): the same rows as the
 * Postgres queries of `trace_events`, from the copy of migration 0013. The table keeps the
 * payload as JSON text, so the payload helpers below give what Postgres's `->>`, `?` and
 * `jsonb_typeof` give. A join with the turn ledger or a reading's table (they stay in
 * Postgres) is two steps: the ids from Postgres, then the events by id from here.
 *
 * The copy is written after the Postgres commit and waits for its insert, so a job that
 * starts after the ingest reads the events it wrote.
 */

/** The live rows of `trace_events` (deleted ones and old versions merged away). */
export const TRACE_EVENTS = raw("trace_events FINAL");

/** The live rows of `trace_event_hits`. */
export const TRACE_EVENT_HITS = raw("trace_event_hits FINAL");

/** How many ids one read of events by id takes. */
const ID_CHUNK = 1_000;

type PathPart = string | number;

function pathArgs(path: readonly PathPart[]): ChSql {
  return join(
    path.map((part) =>
      typeof part === "number" ? raw(String(Math.trunc(part))) : ch`${param(part, "String")}`,
    ),
    ", ",
  );
}

/**
 * `payload -> 'a' ->> 'b'` of Postgres: a string's text, another value's JSON text, null when
 * absent or JSON null. A number in the path is an array index (-1: the last item).
 */
export function payloadText(...path: PathPart[]): ChSql {
  const args = pathArgs(path);
  return ch`multiIf(JSONType(payload, ${args}) = 'Null', NULL,
    JSONType(payload, ${args}) = 'String', JSONExtractString(payload, ${args}),
    JSONExtractRaw(payload, ${args}))`;
}

/** `payload -> 'a'` when it is of this JSON type, as its JSON text; else null. */
export function payloadJsonIf(type: PayloadType, ...path: PathPart[]): ChSql {
  const args = pathArgs(path);
  return ch`if(${payloadIs(type, ...path)}, JSONExtractRaw(payload, ${args}), NULL)`;
}

/** The JSON types of `jsonb_typeof`, by ClickHouse's `JSONType` names. */
export type PayloadType = "string" | "array" | "object" | "boolean" | "number";

const CH_TYPES: Record<PayloadType, readonly string[]> = {
  string: ["String"],
  array: ["Array"],
  object: ["Object"],
  boolean: ["Bool"],
  number: ["Int64", "UInt64", "Double"],
};

/** `jsonb_typeof(payload -> 'a') = type`. */
export function payloadIs(type: PayloadType, ...path: PathPart[]): ChSql {
  return ch`JSONType(payload, ${pathArgs(path)}) IN (${join(
    CH_TYPES[type].map((name) => raw(`'${name}'`)),
    ", ",
  )})`;
}

/** `payload ? 'a'` (the key is there, even with a JSON null). */
export function payloadHas(...path: PathPart[]): ChSql {
  return ch`JSONHas(payload, ${pathArgs(path)})`;
}

/** `coalesce(payload ->> 'a', '') <> ''`. */
export function payloadFilled(...path: PathPart[]): ChSql {
  return ch`coalesce(${payloadText(...path)}, '') != ''`;
}

/** An event's time in epoch milliseconds, with its microseconds, as Postgres's `extract(epoch …) * 1000`. */
export const EVENT_TIME_MS = raw("toUnixTimestamp64Micro(event_time) / 1000");

/** A ClickHouse time of a row, as Postgres's driver gives it. */
export function chDate(value: string): Date {
  return fromChDateTime(value);
}

/** A JSON value a row carries as text (an array or an object), parsed; null stays null. */
export function parsedJson<T>(value: string | null | undefined): T | null {
  return value == null ? null : (JSON.parse(value) as T);
}

/**
 * The rows of `select` from the live events of these ids (and `where`, when given), in reads of
 * {@link ID_CHUNK} ids. `select` names the columns; an id with no event is absent.
 */
export async function eventsById<T>(
  client: ClickHouseClient,
  projectId: string,
  ids: readonly string[],
  select: ChSql,
  where?: ChSql,
): Promise<T[]> {
  const unique = [...new Set(ids)];
  const out: T[] = [];
  for (let i = 0; i < unique.length; i += ID_CHUNK) {
    const chunk = unique.slice(i, i + ID_CHUNK);
    out.push(
      ...(await chRows<T>(
        client,
        ch`SELECT ${select} FROM ${TRACE_EVENTS}
          WHERE project_id = ${projectId} AND id IN ${chunk}${where ? ch` AND (${where})` : raw("")}`,
      )),
    );
  }
  return out;
}

/** A Postgres handle that can read the turn ledger. */
type StepsDb = Pick<ReturnType<typeof getDb>, "select">;

/**
 * The distinct (turn, trace id) pairs of these turns' steps, where the step's event carries a
 * trace id: the join of `trace_turn_steps` with `trace_events` in two steps, the steps from
 * Postgres, then their events' trace ids from ClickHouse.
 */
export async function stepTraceIds(
  client: ClickHouseClient,
  projectId: string,
  turnIds: readonly string[],
  db: StepsDb,
): Promise<{ turnId: string; traceId: string }[]> {
  const steps: { turnId: string; eventId: string }[] = [];
  const unique = [...new Set(turnIds)];
  for (let i = 0; i < unique.length; i += ID_CHUNK) {
    steps.push(
      ...(await db
        .select({ turnId: traceTurnSteps.turnId, eventId: traceTurnSteps.traceEventId })
        .from(traceTurnSteps)
        .where(inArray(traceTurnSteps.turnId, unique.slice(i, i + ID_CHUNK)))),
    );
  }
  const traces = new Map(
    (
      await eventsById<{ id: string; trace_id: string }>(
        client,
        projectId,
        steps.map((step) => step.eventId),
        ch`id, trace_id`,
        raw("trace_id IS NOT NULL"),
      )
    ).map((row) => [row.id, row.trace_id]),
  );
  const seen = new Set<string>();
  const out: { turnId: string; traceId: string }[] = [];
  for (const step of steps) {
    const traceId = traces.get(step.eventId);
    const key = `${step.turnId}\u0000${traceId}`;
    if (!traceId || seen.has(key)) continue;
    seen.add(key);
    out.push({ turnId: step.turnId, traceId });
  }
  return out;
}
