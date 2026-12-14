import { and, eq, inArray, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { evidenceKeys } from "@/lib/ingest/attribute-mappings/decision";
import { loadAttributeMappings } from "@/lib/ingest/attribute-mappings/store";
import { type FoundDecision, findDecisions } from "@/lib/ingest/decisions/decision";
import { RATEL_DECISION } from "@/lib/ingest/otlp/constants";
import { otelSpans } from "@/lib/ingest/otlp/schema";
import { humanSpanName } from "@/lib/ingest/otlp/step-kind";
import { ch, chRows, fromChDateTime, raw } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import type { ReplayDb } from "./load";

/**
 * The decisions in the spans of some traces. Read from the stored spans at each view, so a change
 * of the project's own decision keys (ADR-0026) applies at once, to the stored traces too. Counts
 * and ids only: a decision span keeps no text. With the trace reads on ClickHouse
 * (`telemetryReadClient`), the spans come from its `spans` table (RTL-2248).
 */

const ID_CHUNK = 500;
/** The decision spans that are read for one session. */
const MAX_SPANS = 1_000;
const parent = alias(otelSpans, "parent");

export async function loadDecisions(
  projectId: string,
  traceIds: readonly string[],
  db: ReplayDb,
): Promise<FoundDecision[]> {
  if (traceIds.length === 0) return [];
  const mappings = (await loadAttributeMappings(projectId, db)).decision ?? [];
  const keys = [RATEL_DECISION.name, ...evidenceKeys(mappings)];
  const out: FoundDecision[] = [];
  const client = await telemetryReadClient();
  for (let i = 0; i < traceIds.length && out.length < MAX_SPANS; i += ID_CHUNK) {
    const chunk = traceIds.slice(i, i + ID_CHUNK);
    const rows = client
      ? await chDecisionSpans(client, projectId, chunk, keys, MAX_SPANS - out.length)
      : await db
          .select({
            traceId: otelSpans.traceId,
            spanId: otelSpans.spanId,
            parentSpanId: otelSpans.parentSpanId,
            name: otelSpans.name,
            spanClass: otelSpans.spanClass,
            operationName: otelSpans.operationName,
            startedAt: otelSpans.startedAt,
            durationMs: otelSpans.durationMs,
            statusCode: otelSpans.statusCode,
            model: otelSpans.model,
            attributes: otelSpans.attributes,
            events: otelSpans.events,
            parentClass: parent.spanClass,
            parentName: parent.name,
            parentTool: sql<string | null>`${parent.attributes} ->> 'gen_ai.tool.name'`,
          })
          .from(otelSpans)
          .leftJoin(
            parent,
            and(
              eq(parent.projectId, projectId),
              eq(parent.traceId, otelSpans.traceId),
              eq(parent.spanId, otelSpans.parentSpanId),
            ),
          )
          .where(
            and(
              eq(otelSpans.projectId, projectId),
              inArray(otelSpans.traceId, chunk),
              or(...keys.map((key) => sql`${otelSpans.attributes} ? ${key}`)),
            ),
          )
          .orderBy(otelSpans.startedAt, otelSpans.spanId)
          .limit(MAX_SPANS - out.length);
    out.push(
      ...findDecisions(
        rows.map(({ parentClass, parentName, parentTool, ...row }) => ({
          ...row,
          parentTool:
            parentClass === "tool" ? (parentTool ?? humanSpanName(parentName ?? "")) : null,
        })),
        mappings,
      ),
    );
  }
  return out;
}

type DecisionRow = Omit<Parameters<typeof findDecisions>[0][number], "parentTool"> & {
  parentClass: string | null;
  parentName: string | null;
  parentTool: string | null;
};

/** The spans of `traceIds` that carry one of `keys`, with their parent's class, name and tool. */
async function chDecisionSpans(
  client: NonNullable<Awaited<ReturnType<typeof telemetryReadClient>>>,
  projectId: string,
  traceIds: string[],
  keys: string[],
  limit: number,
): Promise<DecisionRow[]> {
  const rows = await chRows<
    Omit<DecisionRow, "startedAt" | "attributes" | "events"> & {
      started: string;
      attributesJson: string;
      eventsJson: string | null;
    }
  >(
    client,
    ch`SELECT s.trace_id AS traceId, s.span_id AS spanId, s.parent_span_id AS parentSpanId,
        s.name AS name, s.span_class AS spanClass, s.operation_name AS operationName,
        toString(s.started_at) AS started, s.duration_ms AS durationMs,
        s.status_code AS statusCode, s.model AS model, s.attributes_json AS attributesJson,
        s.events AS eventsJson, p.span_class AS parentClass, p.name AS parentName,
        p.tool AS parentTool
      FROM (
        SELECT * FROM spans FINAL
        WHERE project_id = ${projectId} AND trace_id IN ${traceIds}
          AND hasAny(mapKeys(attributes), ${keys})
      ) AS s
      LEFT JOIN (
        SELECT trace_id, span_id, span_class, name,
          if(mapContains(attributes, 'gen_ai.tool.name'), attributes['gen_ai.tool.name'], NULL) AS tool
        FROM spans FINAL
        WHERE project_id = ${projectId} AND trace_id IN ${traceIds}
      ) AS p ON p.trace_id = s.trace_id AND p.span_id = s.parent_span_id
      ORDER BY s.started_at, s.span_id
      LIMIT ${raw(String(Math.max(0, Math.trunc(limit))))}`,
  );
  return rows.map(({ started, attributesJson, eventsJson, ...row }) => ({
    ...row,
    startedAt: fromChDateTime(started),
    attributes: JSON.parse(attributesJson) as DecisionRow["attributes"],
    events: eventsJson ? (JSON.parse(eventsJson) as DecisionRow["events"]) : null,
  }));
}
