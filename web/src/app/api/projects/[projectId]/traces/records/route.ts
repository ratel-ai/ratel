import { findProjectScope } from "@/lib/console/scope/project-scope";
import { isDbConfigured } from "@/lib/platform/db/client";
import { setRequestLogContext, withRequestLog } from "@/lib/platform/request-log";
import { getSessionContext } from "@/lib/platform/session";
import { loadRecords, recordsResponse } from "@/lib/views/traces/records-route";

/**
 * POST /api/projects/:projectId/traces/records: what the Traces lists show of the traces, sessions
 * or spans that one page of an RQL result names. A read: the ids are in the body because a page of
 * them can be longer than an address. No product event.
 */
export const POST = withRequestLog(handlePost);

async function handlePost(
  request: Request,
  context: { params: Promise<{ projectId: string }> },
): Promise<Response> {
  const { projectId } = await context.params;
  return recordsResponse(projectId, request, {
    dbConfigured: isDbConfigured,
    getSession: async () => {
      const session = await getSessionContext();
      return session ? { userId: session.user.id } : null;
    },
    // One organization per session: the project must be one of its projects.
    findProject: async (id) => {
      const scope = await findProjectScope(id);
      // The rows of an RQL result, which keeps the full history.
      return scope
        ? {
            projectId: scope.project.id,
            organizationId: scope.organization.id,
            historyDays: null,
          }
        : null;
    },
    setLogContext: (fields) => setRequestLogContext(request, fields),
    loadRecords,
  });
}
