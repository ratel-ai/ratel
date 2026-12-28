import { withRequestLog } from "@/lib/platform/request-log";
import { handleCreateServerEval } from "@/lib/views/mcp-evals/console-api";
import { mcpEvalApiDeps } from "@/lib/views/mcp-evals/console-deps";

type Context = { params: Promise<{ projectId: string; serverId: string }> };

/** POST /api/projects/[projectId]/evals/servers/[serverId]/evals: an eval of the server with its rows. */
export const POST = withRequestLog(async (request: Request, context: Context) => {
  const { projectId, serverId } = await context.params;
  return handleCreateServerEval(request, projectId, serverId, mcpEvalApiDeps);
});
