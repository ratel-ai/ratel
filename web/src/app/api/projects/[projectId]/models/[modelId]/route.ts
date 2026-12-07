import { withRequestLog } from "@/lib/platform/request-log";
import { handleEditModel, handleGetModel } from "@/lib/views/agent-config/console-api";
import { agentConfigApiDeps } from "@/lib/views/agent-config/console-deps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ projectId: string; modelId: string }> };

/** GET /api/projects/[projectId]/models/[modelId]. */
export const GET = withRequestLog(async (_request: Request, context: Context) => {
  const { projectId, modelId } = await context.params;
  return handleGetModel(projectId, modelId, agentConfigApiDeps);
});

/** PATCH /api/projects/[projectId]/models/[modelId] { expectedVersion?, ...fields }. */
export const PATCH = withRequestLog(async (request: Request, context: Context) => {
  const { projectId, modelId } = await context.params;
  return handleEditModel(request, projectId, modelId, agentConfigApiDeps);
});
