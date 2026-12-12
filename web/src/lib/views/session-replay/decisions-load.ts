import { and, eq, inArray, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { evidenceKeys } from "@/lib/ingest/attribute-mappings/decision";
import { loadAttributeMappings } from "@/lib/ingest/attribute-mappings/store";
import { type FoundDecision, findDecisions } from "@/lib/ingest/decisions/decision";
import { RATEL_DECISION } from "@/lib/ingest/otlp/constants";
import { otelSpans } from "@/lib/ingest/otlp/schema";
import { humanSpanName } from "@/lib/ingest/otlp/step-kind";
import type { ReplayDb } from "./load";

/**
 * The decisions in the spans of some traces. Read from the stored spans at each view, so a change
 * of the project's own decision keys (ADR-0026) applies at once, to the stored traces too. Counts
 * and ids only: a decision span keeps no text.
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
  for (let i = 0; i < traceIds.length && out.length < MAX_SPANS; i += ID_CHUNK) {
    const rows = await db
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
          inArray(otelSpans.traceId, traceIds.slice(i, i + ID_CHUNK)),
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
