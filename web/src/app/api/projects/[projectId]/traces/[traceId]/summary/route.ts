import { findProjectScope } from "@/lib/console/scope/project-scope";
import { isDbConfigured } from "@/lib/platform/db/client";
import { withStatementTimeout } from "@/lib/platform/db/statement-timeout";
import { getLogger } from "@/lib/platform/logger";
import { setRequestLogContext, withRequestLog } from "@/lib/platform/request-log";
import { getSessionContext } from "@/lib/platform/session";
import { reportServerException } from "@/lib/platform/telemetry";
import { readMissingParentRuns } from "@/lib/readings/trace-signals/missing-parent-gate";
import { readUnifiedRunStatus } from "@/lib/readings/trace-signals/run-status-gate";
import { loadPayloadContent } from "@/lib/synthesis/traces/payload-content";
import { getTraceSpansWithTruncation } from "@/lib/synthesis/traces/queries";
import { runSummaryResponse } from "@/lib/synthesis/traces/v2/run-summary-route";

const logger = getLogger("traces/run-summary-route");

/** The v2 run Panel: one run as a conversation, for a member of its project. A read; no product event. */
export const GET = withRequestLog(handleGet);

async function handleGet(
  request: Request,
  context: { params: Promise<{ projectId: string; traceId: string }> },
): Promise<Response> {
  const params = await context.params;
  if (!isDbConfigured()) {
    return Response.json({ ok: false, message: "This run isn't available." }, { status: 404 });
  }
  const session = await getSessionContext();
  return runSummaryResponse(params, {
    getSession: async () =>
      session ? { userId: session.user.id, externalId: session.user.externalId } : null,
    // One organization per session: the project must be one of its projects.
    findProject: async (projectId) => {
      const scope = await findProjectScope(projectId);
      return scope ? { projectId: scope.project.id, organizationId: scope.organization.id } : null;
    },
    loadSpans: (projectId, traceId) =>
      withStatementTimeout((db) => getTraceSpansWithTruncation(projectId, traceId, db), {
        operation: "trace_run_summary",
      }),
    unifiedRunStatus: readUnifiedRunStatus,
    missingParentRuns: readMissingParentRuns,
    loadPayload: (projectId, traceId) =>
      withStatementTimeout((db) => loadPayloadContent(projectId, traceId, db), {
        operation: "trace_run_payload",
      }),
    setLogContext: (fields) => setRequestLogContext(request, fields),
    logError: (fields, message) => logger.error(fields, message),
    reportException: reportServerException,
    aborted: () => request.signal.aborted,
  });
}
