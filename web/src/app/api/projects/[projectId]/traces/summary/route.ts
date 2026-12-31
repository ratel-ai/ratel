import { findProjectScope } from "@/lib/console/scope/project-scope";
import { traceHistoryOf } from "@/lib/console/scope/trace-history";
import { isDbConfigured } from "@/lib/platform/db/client";
import { setRequestLogContext, withRequestLog } from "@/lib/platform/request-log";
import { getSessionContext } from "@/lib/platform/session";
import { loadTabSummary } from "@/lib/synthesis/traces-sessions/summary";
import { tabSummaryResponse } from "@/lib/synthesis/traces-sessions/tab-routes";

/**
 * GET /api/projects/:projectId/traces/summary?tab=sessions|spans|logs&window=24h|7d|30d:
 * the summary inside one Traces tab (RC-312, RC-331), in that tab's unit. With
 * `&scope=list&range=…&from=…&to=…` it reads the tab list's own range (RTL-25).
 * A slow aggregate answers
 * `status: "unavailable"`, not an error. A read; no product event.
 */
export const GET = withRequestLog(handleGet);

async function handleGet(
  request: Request,
  context: { params: Promise<{ projectId: string }> },
): Promise<Response> {
  const { projectId } = await context.params;
  return tabSummaryResponse(projectId, new URL(request.url).searchParams, {
    loadSummary: (id, tab, timeframe) => loadTabSummary(id, tab, timeframe),
    dbConfigured: isDbConfigured,
    getSession: async () => {
      const session = await getSessionContext();
      return session ? { userId: session.user.id } : null;
    },
    // One organization per session: the project must be one of its projects.
    findProject: async (id) => {
      const scope = await findProjectScope(id);
      return scope
        ? {
            projectId: scope.project.id,
            organizationId: scope.organization.id,
            historyDays: traceHistoryOf(scope.organization)?.days ?? null,
          }
        : null;
    },
    setLogContext: (fields) => setRequestLogContext(request, fields),
  });
}
