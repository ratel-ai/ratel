import {
  agentConfigEnabledForProject,
  agentConfigOffForAll,
} from "@/lib/catalog/agent-config/gate";
import { handleAgentConfigPull } from "@/lib/catalog/agent-config/pull-route-handler";
import { publishedConfig, publishedRevisions } from "@/lib/catalog/agent-config/queries";
import { hashApiKey } from "@/lib/platform/api-keys";
import { BEARER_ROUTE_SCOPES } from "@/lib/platform/api-keys/routes";
import { isDbConfigured } from "@/lib/platform/db/client";
import { findActiveApiKeyByHash, touchApiKey } from "@/lib/platform/projects/queries";
import { setRequestLogContext, withRequestLog } from "@/lib/platform/request-log";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /v1/agent-config: the published prompts and models the SDK fetches (ADR-0019). */
export const GET = withRequestLog(async (req: Request) =>
  handleAgentConfigPull(req, {
    scope: BEARER_ROUTE_SCOPES["GET /api/v1/agent-config"],
    offForAll: () => agentConfigOffForAll(),
    enabled: (projectId) => agentConfigEnabledForProject(projectId),
    isDbConfigured,
    hashApiKey,
    findActiveApiKeyByHash,
    touchApiKey,
    publishedRevisions: (projectId) => publishedRevisions(projectId),
    publishedConfig: (projectId) => publishedConfig(projectId),
    setRequestLogContext,
  }),
);
