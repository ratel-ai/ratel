import { withRequestLog } from "@/lib/platform/request-log";
import { handleCreateModel, handleListModels } from "@/lib/views/agent-config/console-api";
import { agentConfigApiDeps } from "@/lib/views/agent-config/console-deps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ projectId: string }> };

/** GET /api/projects/[projectId]/models[?status=]: the Catalog's models, for a member. */
export const GET = withRequestLog(async (request: Request, context: Context) =>
  handleListModels(request, (await context.params).projectId, agentConfigApiDeps),
);

/** POST /api/projects/[projectId]/models: a new model. */
export const POST = withRequestLog(async (request: Request, context: Context) =>
  handleCreateModel(request, (await context.params).projectId, agentConfigApiDeps),
);
