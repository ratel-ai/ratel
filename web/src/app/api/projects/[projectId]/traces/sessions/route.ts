import { findProjectScope } from "@/lib/console/scope/project-scope";
import { traceHistoryOf } from "@/lib/console/scope/trace-history";
import { isDbConfigured } from "@/lib/platform/db/client";
import { setRequestLogContext, withRequestLog } from "@/lib/platform/request-log";
import { getSessionContext } from "@/lib/platform/session";
import { traceFilterFromSearch } from "@/lib/synthesis/traces/v2/filters";
import { loadSessionListPage } from "@/lib/synthesis/traces/v2/sessions-list";
import { sessionsPageResponse } from "@/lib/synthesis/traces-sessions/tab-routes";
import { withReleaseSideFilter } from "@/lib/views/traces/release-side-filter";

/**
 * GET /api/projects/:projectId/traces/sessions?show=all|failed&cursor=<c>&range=…&from=…&to=…:
 * the next page of the Sessions tab (RC-313), newest first, 50 rows, in the tab's window
 * (RTL-25): the sessions-only list (RC-472, RC-503). A read; no product event.
 */
export const GET = withRequestLog(handleGet);

async function handleGet(
  request: Request,
  context: { params: Promise<{ projectId: string }> },
): Promise<Response> {
  const { projectId } = await context.params;
  const params = new URL(request.url).searchParams;
  // RC-506: the next page keeps the property filters. RC-790: the Agent and MCP
  // server filters too, always on here: the core has no `cloud-project-entities` flag.
  const search = params.toString();
  const traces = traceFilterFromSearch(search, { entities: true });
  return sessionsPageResponse(projectId, params, {
    // RAT-2231: Before or After a picked release reads the project's releases, once the project is
    // known to be the session's.
    loadPage: async (id, asked) =>
      loadSessionListPage(id, {
        ...asked,
        traces: await withReleaseSideFilter(id, search, traces),
      }),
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
