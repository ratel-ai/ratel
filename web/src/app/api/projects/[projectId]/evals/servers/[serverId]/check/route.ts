import { withRequestLog } from "@/lib/platform/request-log";
import { handleCheckServer } from "@/lib/views/mcp-evals/console-api";
import { mcpEvalApiDeps } from "@/lib/views/mcp-evals/console-deps";

type Context = { params: Promise<{ projectId: string; serverId: string }> };

/** POST /api/projects/[projectId]/evals/servers/[serverId]/check: starts the server and reads its tools. */
export const POST = withRequestLog(async (_request: Request, context: Context) => {
  const { projectId, serverId } = await context.params;
  return handleCheckServer(projectId, serverId, mcpEvalApiDeps);
});
