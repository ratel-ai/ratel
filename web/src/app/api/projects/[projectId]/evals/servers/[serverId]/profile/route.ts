import { withRequestLog } from "@/lib/platform/request-log";
import { handleSaveServerProfile } from "@/lib/views/mcp-evals/console-api";
import { mcpEvalApiDeps } from "@/lib/views/mcp-evals/console-deps";

type Context = { params: Promise<{ projectId: string; serverId: string }> };

/** PUT /api/projects/[projectId]/evals/servers/[serverId]/profile: a member writes the eval profile. */
export const PUT = withRequestLog(async (request: Request, context: Context) => {
  const { projectId, serverId } = await context.params;
  return handleSaveServerProfile(request, projectId, serverId, mcpEvalApiDeps);
});
