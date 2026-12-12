import { withRequestLog } from "@/lib/platform/request-log";
import { handleArchivePrompt } from "@/lib/views/agent-config/console-api";
import { agentConfigApiDeps } from "@/lib/views/agent-config/console-deps";

type Context = { params: Promise<{ projectId: string; promptId: string }> };

/** POST /api/projects/[projectId]/prompts/[promptId]/archive { expectedVersion? }. */
export const POST = withRequestLog(async (request: Request, context: Context) => {
  const { projectId, promptId } = await context.params;
  return handleArchivePrompt(request, projectId, promptId, agentConfigApiDeps);
});
