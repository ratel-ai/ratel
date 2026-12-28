import { agentFeedbackCapture } from "@/lib/ingest/agent-feedback/ingest";
import { attributeMappingIngest } from "@/lib/ingest/attribute-mappings/ingest";
import { geoIngest } from "@/lib/ingest/geo/ingest";
import { loadPriceOverrides } from "@/lib/ingest/model-pricing/store";
import { type SettleRequest, settleRunSessions } from "@/lib/ingest/otlp/run-sessions";
import { createGenAiLogStore } from "@/lib/ingest/otlp/semconv/gen-ai-log-store";
import { createOtlpRawStore } from "@/lib/ingest/otlp-raw/store";
import { piiIngest } from "@/lib/ingest/pii/ingest";
import { promptMatchIngest } from "@/lib/ingest/prompt-match/ingest";
import { propertyIngest } from "@/lib/ingest/properties/ingest";
import { getDb } from "@/lib/platform/db/client";

type Db = ReturnType<typeof getDb>;

/**
 * What every path that stores an export adds to its spans and logs: the inline routes, the Postgres
 * queue's worker and the Kafka consumer. One builder, so that no path stores spans without one of
 * them (RTL-1774: the Kafka consumer had no property capture). Spread `traces` into the deps of the
 * traces store and `logs` into those of the logs store: they share one gen_ai log store.
 */
export function spanEnrichment(db: Db = getDb()) {
  const genAiLogs = createGenAiLogStore(() => db);
  const modelPricing = {
    loadOverrides: (projectId: string) => loadPriceOverrides(projectId, db),
  };
  // Raw request bodies, within the daily byte cap.
  const otlpRawCapture = { store: createOtlpRawStore({ db }) };
  return {
    traces: {
      // Content sent as gen_ai log records joins its model call, in either order.
      genAiLogs,
      otlpRawCapture,
      // Codes instead of addresses in every row, and no raw copy of a body that holds one.
      locate: geoIngest.locate,
      // Personal data out before a row is built, for a project that turned redaction on.
      redaction: piiIngest,
      // The trace property keys of the batch, and the values of the indexed ones.
      properties: propertyIngest.capture,
      // The project's own attribute keys, read before the standard ones (ADR-0026).
      attributeMappings: attributeMappingIngest.mappings,
      // The prompt version each model call ran, from its system text; never the text (ADR-0030).
      promptMatch: promptMatchIngest.match,
      // The arguments of feedback calls that a tracer writes under keys of its own.
      agentFeedback: agentFeedbackCapture,
      // The project's own prices, read once per batch (RC-482).
      modelPricing,
      // A run whose own span names no session takes the one of its trace, in either order.
      settleRunSessions: (projectId: string, request: SettleRequest) =>
        settleRunSessions(projectId, request, db),
    },
    logs: {
      otlpRawCapture,
      redaction: piiIngest,
      genAiLogJoin: { store: genAiLogs, modelPricing },
    },
  };
}
