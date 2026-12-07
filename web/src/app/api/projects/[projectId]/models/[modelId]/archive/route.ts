import { withRequestLog } from "@/lib/platform/request-log";
import { handleArchiveModel } from "@/lib/views/agent-config/console-api";
import { agentConfigApiDeps } from "@/lib/views/agent-config/console-deps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ projectId: string; modelId: string }> };

/** POST /api/projects/[projectId]/models/[modelId]/archive { expectedVersion? }. */
export const POST = withRequestLog(async (request: Request, context: Context) => {
  const { projectId, modelId } = await context.params;
  return handleArchiveModel(request, projectId, modelId, agentConfigApiDeps);
});
