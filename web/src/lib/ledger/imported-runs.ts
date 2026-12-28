import type { ImportedRunsPort } from "@/lib/contracts/imported-runs";
import { agentFeedbackCapture } from "@/lib/ingest/agent-feedback/ingest";
import { attributeMappingIngest } from "@/lib/ingest/attribute-mappings/ingest";
import { loadPriceOverrides } from "@/lib/ingest/model-pricing/store";
import { type PersistSpansContext, persistDecodedSpans } from "@/lib/ingest/otlp/ingest-spans";
import { insertEventsWithMetrics, insertOtelSpans } from "@/lib/ingest/otlp/queries";
import { settleRunSessions } from "@/lib/ingest/otlp/run-sessions";
import { findRuntimeInvokes } from "@/lib/ingest/otlp/runtime-facts-query";
import { piiIngest } from "@/lib/ingest/pii/ingest";
import { promptMatchIngest } from "@/lib/ingest/prompt-match/ingest";
import { propertyIngest } from "@/lib/ingest/properties/ingest";
import { insertTraceEvents } from "@/lib/ingest/trace-events/queries";
import { enqueueJob } from "@/lib/jobs/queries";
import { runsJobsAfterResponse } from "@/lib/jobs/role";
import { scheduleProjectDrain } from "@/lib/jobs/route-helpers";
import { drainProjectJobs } from "@/lib/jobs/store";
import { registerImportedSourceIds } from "@/lib/ledger/constants";
import { enqueueBuildTraceTurnsJob } from "@/lib/ledger/turns/queries";
import { getDb } from "@/lib/platform/db/client";

export type ImportedRunsDeps = {
  persistDecodedSpans: typeof persistDecodedSpans;
  enqueueBuildTraceTurnsJob: typeof enqueueBuildTraceTurnsJob;
  drainProjectJobs: (projectId: string) => Promise<unknown>;
  enqueueJob: (input: {
    projectId: string;
    kind: string;
    payload?: unknown;
  }) => Promise<{ id: string }>;
  scheduleProjectDrain: (projectId: string) => void;
  runsJobsAfterResponse: () => boolean;
};

const defaultDeps: ImportedRunsDeps = {
  persistDecodedSpans,
  enqueueBuildTraceTurnsJob,
  drainProjectJobs: (projectId) => drainProjectJobs(projectId),
  enqueueJob: (input) => enqueueJob(input),
  scheduleProjectDrain: (projectId) => scheduleProjectDrain(projectId),
  runsJobsAfterResponse: () => runsJobsAfterResponse(),
};

/**
 * How an import stores its spans. No quotaOrgId: an import never spends the monthly event allowance, so it can
 * never lock out live ingest. It is bounded by its own caps instead. No fold kick either: the cron drain's
 * safety net folds imported runs paced. A span already stored is rewritten: a reprocess after a mapper fix
 * must reach `otel_spans`.
 */
export const IMPORT_PERSIST_CONTEXT = {
  endpoint: "health_import",
  foldIntentGraph: false,
  spanConflict: "update",
} as const satisfies Omit<PersistSpansContext, "projectId" | "organization">;

/**
 * The core's ingest and job queue for imported runs, lent to the edition at startup
 * (`instrumentation-node.ts`). The bodies are upstream's `storeDeps` in
 * `lib/health-imports/start.ts`, which the edition calls through this port.
 */
export function createImportedRuns(deps: ImportedRunsDeps = defaultDeps): ImportedRunsPort {
  return {
    persist: (projectId, organization, spans, report) =>
      deps.persistDecodedSpans(
        spans,
        { projectId, organization, ...IMPORT_PERSIST_CONTEXT },
        {
          insertEventsWithMetrics,
          insertTraceEvents,
          insertOtelSpans,
          // The drain runs once at the end, rather than per batch.
          traceTurns: {
            enqueueBuild: (id) => deps.enqueueBuildTraceTurnsJob(id),
            scheduleProjectDrain: () => {},
          },
          findRuntimeInvokes: (id, probe) => findRuntimeInvokes(id, probe),
          settleRunSessions: (id, request) => settleRunSessions(id, request),
          // No dedupe: an imported run's `invoke_agent` root carries no model or
          // usage, so it is never a call to dedupe.
          agentSpanDedupe: null,
          // The project's own model prices, as live ingest reads them (RC-482).
          modelPricing: { loadOverrides: (id) => loadPriceOverrides(id, getDb()) },
          // An imported run is redacted as a received one is, for a project that turned it on.
          redaction: piiIngest,
          // An imported trace is the project's own: its keys are listed and its indexed values
          // stored, as live ingest does (RTL-1774). A rewrite only adds counts to the same keys.
          properties: propertyIngest.capture,
          // The project's own attribute keys (ADR-0026), as live ingest reads them.
          attributeMappings: attributeMappingIngest.mappings,
          // The prompt version of each model call, as live ingest infers it (ADR-0030).
          promptMatch: promptMatchIngest.match,
          agentFeedback: agentFeedbackCapture,
          logError: report.logError,
          captureFailure: report.captureFailure,
        },
      ),
    requestReading: async (projectId) => {
      // The run rides on the build: the build enqueues it once it has caught up, so it reads
      // every run the import stored instead of racing the build for them.
      await deps.enqueueBuildTraceTurnsJob(projectId, undefined, { reading: "manual" });
      // An API-only process leaves the build to the worker (APP_ROLE, lib/jobs/role.ts).
      if (deps.runsJobsAfterResponse()) await deps.drainProjectJobs(projectId);
    },
    enqueueJob: (projectId, kind, payload) => deps.enqueueJob({ projectId, kind, payload }),
    scheduleDrain: (projectId) => deps.scheduleProjectDrain(projectId),
    registerSourceIds: (ids) => registerImportedSourceIds(ids),
  };
}
