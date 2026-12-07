import { ifNoneMatchMatches } from "@/lib/catalog/wire-v2";
import type { hashApiKey as hashApiKeyFn } from "@/lib/platform/api-keys";
import { authenticateApiKey } from "@/lib/platform/api-keys/authenticate";
import type { ApiKeyScope } from "@/lib/platform/api-keys/scopes";
import type { isDbConfigured as isDbConfiguredFn } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import type {
  findActiveApiKeyByHash as findActiveApiKeyByHashFn,
  touchApiKey as touchApiKeyFn,
} from "@/lib/platform/projects/queries";
import type { setRequestLogContext as setRequestLogContextFn } from "@/lib/platform/request-log";
import { reportServerException } from "@/lib/platform/telemetry";
import type { publishedConfig as publishedConfigFn } from "./queries";
import { configVersionOf, type Revision } from "./wire";

/**
 * `GET /v1/agent-config` (ADR-0019): the project's published prompts and models for the SDK,
 * with a project API key (`catalog:read`). The ETag comes from the published revisions alone,
 * so a client that is up to date gets its 304 without the server reading any prompt's text. The
 * 200 body carries the version of the rows it serves, read in the same pass.
 */
export interface AgentConfigPullDeps {
  scope: ApiKeyScope;
  /** The `agentConfig` switch is off for every project: answer 404 before any lookup. */
  offForAll: () => boolean;
  /** The `agentConfig` switch for the key's project. */
  enabled: (projectId: string) => Promise<boolean>;
  isDbConfigured: typeof isDbConfiguredFn;
  hashApiKey: typeof hashApiKeyFn;
  findActiveApiKeyByHash: typeof findActiveApiKeyByHashFn;
  touchApiKey: typeof touchApiKeyFn;
  publishedRevisions: (projectId: string) => Promise<Revision[]>;
  publishedConfig: (projectId: string) => ReturnType<typeof publishedConfigFn>;
  setRequestLogContext?: typeof setRequestLogContextFn;
}

const ERROR_STATUS = {
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  unavailable: 503,
} as const;
type ErrorCode = keyof typeof ERROR_STATUS;

const logger = getLogger("catalog/agent-config-pull");

export async function handleAgentConfigPull(
  req: Request,
  deps: AgentConfigPullDeps,
): Promise<Response> {
  if (deps.offForAll()) return fail("not_found", "Not found.");

  const authz = req.headers.get("authorization") ?? "";
  if (!/^Bearer\s+.+$/i.test(authz)) {
    return fail("unauthorized", "Missing or malformed Authorization: Bearer <key>.");
  }
  if (!deps.isDbConfigured()) {
    return fail("unavailable", "Agent config is not available. Database not configured.");
  }

  const auth = await authenticateApiKey(authz, deps.scope, deps);
  if (!auth.ok) {
    if (auth.reason === "forbidden") return fail("forbidden", auth.message);
    if (auth.reason === "unavailable") return fail("unavailable", auth.message);
    return fail("unauthorized", "Invalid or revoked API key.");
  }
  const { projectId, id: apiKeyId } = auth.apiKey;
  deps.setRequestLogContext?.(req, { project_id: projectId });

  if (!(await deps.enabled(projectId))) return fail("not_found", "Not found.");

  const inm = req.headers.get("if-none-match");
  const current = configVersionOf(await deps.publishedRevisions(projectId));
  if (ifNoneMatchMatches(inm, current.etag)) {
    await touchBestEffort(deps, apiKeyId, projectId);
    return new Response(null, { status: 304, headers: headers(current.etag) });
  }

  const config = await deps.publishedConfig(projectId);
  const served = configVersionOf(config.revisions);
  await touchBestEffort(deps, apiKeyId, projectId);
  if (ifNoneMatchMatches(inm, served.etag)) {
    return new Response(null, { status: 304, headers: headers(served.etag) });
  }
  return Response.json(
    { configVersion: served.hex, prompts: config.prompts, models: config.models },
    { headers: headers(served.etag) },
  );
}

function fail(code: ErrorCode, message: string): Response {
  return Response.json({ error: { code, message } }, { status: ERROR_STATUS[code] });
}

function headers(etag: string): { ETag: string; "Cache-Control": string } {
  return { ETag: etag, "Cache-Control": "no-cache" };
}

async function touchBestEffort(
  deps: AgentConfigPullDeps,
  apiKeyId: string,
  projectId: string,
): Promise<void> {
  try {
    await deps.touchApiKey(apiKeyId);
  } catch (error) {
    logger.error({ err: error, project_id: projectId }, "agent config api key heartbeat failed");
    reportServerException(error, `project:${projectId}`, {
      module: "catalog/agent-config-pull",
      project_id: projectId,
    });
  }
}
