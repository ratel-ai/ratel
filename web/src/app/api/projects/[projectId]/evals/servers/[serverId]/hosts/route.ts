import { withRequestLog } from "@/lib/platform/request-log";
import { handlePermitServerHost, handleReadServerHosts } from "@/lib/views/mcp-evals/console-api";
import { mcpEvalApiDeps } from "@/lib/views/mcp-evals/console-deps";

type Context = { params: Promise<{ projectId: string; serverId: string }> };

/** GET /api/projects/[projectId]/evals/servers/[serverId]/hosts: the hosts of the profile, with their aliases. */
export const GET = withRequestLog(async (_request: Request, context: Context) => {
  const { projectId, serverId } = await context.params;
  return handleReadServerHosts(projectId, serverId, mcpEvalApiDeps);
});

/** PUT /api/projects/[projectId]/evals/servers/[serverId]/hosts: a member permits one production host, or takes it back. */
export const PUT = withRequestLog(async (request: Request, context: Context) => {
  const { projectId, serverId } = await context.params;
  return handlePermitServerHost(request, projectId, serverId, mcpEvalApiDeps);
});
