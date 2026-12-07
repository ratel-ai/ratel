import { withRequestLog } from "@/lib/platform/request-log";
import { handlePublishPrompt } from "@/lib/views/agent-config/console-api";
import { agentConfigApiDeps } from "@/lib/views/agent-config/console-deps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ projectId: string; promptId: string }> };

/** POST /api/projects/[projectId]/prompts/[promptId]/publish { expectedVersion? }. */
export const POST = withRequestLog(async (request: Request, context: Context) => {
  const { projectId, promptId } = await context.params;
  return handlePublishPrompt(request, projectId, promptId, agentConfigApiDeps);
});
