import { withRequestLog } from "@/lib/platform/request-log";
import { handleSuggestCases } from "@/lib/views/mcp-evals/console-api";
import { mcpEvalApiDeps } from "@/lib/views/mcp-evals/console-deps";

type Context = { params: Promise<{ projectId: string; serverId: string }> };

/** GET /api/projects/[projectId]/evals/servers/[serverId]/suggestions: cases from the traces of the server. */
export const GET = withRequestLog(async (request: Request, context: Context) => {
  const { projectId, serverId } = await context.params;
  return handleSuggestCases(request, projectId, serverId, mcpEvalApiDeps);
});
