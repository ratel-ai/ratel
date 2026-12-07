import { withRequestLog } from "@/lib/platform/request-log";
import { handleCreatePrompt, handleListPrompts } from "@/lib/views/agent-config/console-api";
import { agentConfigApiDeps } from "@/lib/views/agent-config/console-deps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ projectId: string }> };

/** GET /api/projects/[projectId]/prompts[?status=]: the Catalog's prompts, for a member. */
export const GET = withRequestLog(async (request: Request, context: Context) =>
  handleListPrompts(request, (await context.params).projectId, agentConfigApiDeps),
);

/** POST /api/projects/[projectId]/prompts: a new prompt. */
export const POST = withRequestLog(async (request: Request, context: Context) =>
  handleCreatePrompt(request, (await context.params).projectId, agentConfigApiDeps),
);
