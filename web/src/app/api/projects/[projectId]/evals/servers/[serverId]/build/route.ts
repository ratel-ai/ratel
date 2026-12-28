import { withRequestLog } from "@/lib/platform/request-log";
import { handleBuildServer } from "@/lib/views/mcp-evals/console-api";
import { mcpEvalApiDeps } from "@/lib/views/mcp-evals/console-deps";

type Context = { params: Promise<{ projectId: string; serverId: string }> };

/** POST /api/projects/[projectId]/evals/servers/[serverId]/build: asks for the image of the server. */
export const POST = withRequestLog(async (_request: Request, context: Context) => {
  const { projectId, serverId } = await context.params;
  return handleBuildServer(projectId, serverId, mcpEvalApiDeps);
});
