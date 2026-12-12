import { ingestQueueRouteDeps } from "@/lib/composition/registry";
import { loadPriceOverrides } from "@/lib/ingest/model-pricing/store";
import { handleLogsRequest } from "@/lib/ingest/otlp/logs-route-handler";
import { insertOtelLogs } from "@/lib/ingest/otlp/queries";
import { createGenAiLogStore } from "@/lib/ingest/otlp/semconv/gen-ai-log-store";
import { createOtlpRawStore } from "@/lib/ingest/otlp-raw/store";
import { piiIngest } from "@/lib/ingest/pii/ingest";
import { ingestWriterRouteDeps } from "@/lib/ingest/queue/ingest-writer";
import { hashApiKey } from "@/lib/platform/api-keys";
import { BEARER_ROUTE_SCOPES } from "@/lib/platform/api-keys/routes";
import { getDb, isDbConfigured } from "@/lib/platform/db/client";
import { getOrganizationByProjectId } from "@/lib/platform/organizations";
import { findActiveApiKeyByHash, touchApiKey } from "@/lib/platform/projects/queries";
import { setRequestLogContext, withRequestLog } from "@/lib/platform/request-log";
import { trackServerEvent } from "@/lib/platform/telemetry";

/** POST /api/v1/logs — API-key-authenticated OTLP log ingest. */
export const POST = withRequestLog(handlePost);

async function handlePost(req: Request) {
  return handleLogsRequest(req, {
    scope: BEARER_ROUTE_SCOPES["POST /api/v1/logs"],
    isDbConfigured,
    hashApiKey,
    findActiveApiKeyByHash,
    touchApiKey,
    insertOtelLogs,
    trackServerEvent,
    getOrganizationByProjectId,
    setRequestLogContext,
    otlpRawCapture: { store: createOtlpRawStore() },
    // Personal data out before a row is stored, for a project that turned redaction on.
    redaction: piiIngest,
    genAiLogJoin: {
      store: createGenAiLogStore(),
      // As span ingest reads them: a restated call keeps the project's prices (RC-482).
      modelPricing: {
        loadOverrides: (projectId) => loadPriceOverrides(projectId, getDb()),
      },
    },
    // Queue the batch for a worker when EXPERIMENTAL_INGEST_QUEUE=1 (RTL-314).
    ingestQueue: ingestQueueRouteDeps(),
    // Publish to Kafka instead when INGEST_KAFKA_WRITE=1 (ADR-0010); the driver loads only then.
    ingestWriter: ingestWriterRouteDeps(),
  });
}
