import { withRequestLog } from "@/lib/platform/request-log";
import { handleEditPrompt, handleGetPrompt } from "@/lib/views/agent-config/console-api";
import { agentConfigApiDeps } from "@/lib/views/agent-config/console-deps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ projectId: string; promptId: string }> };

/** GET /api/projects/[projectId]/prompts/[promptId]. */
export const GET = withRequestLog(async (_request: Request, context: Context) => {
  const { projectId, promptId } = await context.params;
  return handleGetPrompt(projectId, promptId, agentConfigApiDeps);
});

/** PATCH /api/projects/[projectId]/prompts/[promptId] { expectedVersion?, ...fields }. */
export const PATCH = withRequestLog(async (request: Request, context: Context) => {
  const { projectId, promptId } = await context.params;
  return handleEditPrompt(request, projectId, promptId, agentConfigApiDeps);
});
