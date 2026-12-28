import { withRequestLog } from "@/lib/platform/request-log";
import { handleRemoveServerSecret, handleSetServerSecret } from "@/lib/views/mcp-evals/console-api";
import { mcpEvalApiDeps } from "@/lib/views/mcp-evals/console-deps";

type Context = { params: Promise<{ projectId: string; serverId: string; name: string }> };

/** PUT /api/projects/[projectId]/evals/servers/[serverId]/secrets/[name]: an admin sets a secret of the profile. */
export const PUT = withRequestLog(async (request: Request, context: Context) => {
  const { projectId, serverId, name } = await context.params;
  return handleSetServerSecret(request, projectId, serverId, name, mcpEvalApiDeps);
});

/** DELETE /api/projects/[projectId]/evals/servers/[serverId]/secrets/[name]: an admin removes it. */
export const DELETE = withRequestLog(async (_request: Request, context: Context) => {
  const { projectId, serverId, name } = await context.params;
  return handleRemoveServerSecret(projectId, serverId, name, mcpEvalApiDeps);
});
