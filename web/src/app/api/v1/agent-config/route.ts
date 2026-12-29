import { handleAgentConfigPull } from "@/lib/catalog/agent-config/pull-route-handler";
import { publishedConfig, publishedRevisions } from "@/lib/catalog/agent-config/queries";
import { hashApiKey } from "@/lib/platform/api-keys";
import { BEARER_ROUTE_SCOPES } from "@/lib/platform/api-keys/routes";
import { isDbConfigured } from "@/lib/platform/db/client";
import { findActiveApiKeyByHash, touchApiKey } from "@/lib/platform/projects/queries";
import { setRequestLogContext, withRequestLog } from "@/lib/platform/request-log";
import { livePlaybook } from "@/lib/views/harness/ship";
import { runTokenConfig } from "@/lib/views/sandboxes/run-config";

/** GET /v1/agent-config: the published prompts and models the SDK fetches (ADR-0019),
 * and the approved playbook (ADR-0039). */
export const GET = withRequestLog(async (req: Request) =>
  handleAgentConfigPull(req, {
    scope: BEARER_ROUTE_SCOPES["GET /api/v1/agent-config"],
    isDbConfigured,
    hashApiKey,
    findActiveApiKeyByHash,
    touchApiKey,
    publishedRevisions: (projectId) => publishedRevisions(projectId),
    publishedConfig: (projectId) => publishedConfig(projectId),
    livePlaybook: (projectId) => livePlaybook(projectId),
    setRequestLogContext,
    // A sandbox run reads its project's config with its run token, read-only (#810).
    runToken: runTokenConfig(),
  }),
);
