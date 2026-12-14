import { onboardingFlowEnabled } from "@/lib/console/onboarding/flow/gate";
import { findProjectScope } from "@/lib/console/scope/project-scope";
import { issueProjectApiKey } from "@/lib/platform/api-key-actions";
import { apiKeyCreationRefusal } from "@/lib/platform/api-key-creation";
import { keepApiKeySecret } from "@/lib/platform/api-key-secrets";
import { generateApiKey } from "@/lib/platform/api-keys";
import { BASE_URL } from "@/lib/platform/app-config";
import { featureEnabled, featureOffForAll } from "@/lib/platform/experimental-features";
import { getLogger } from "@/lib/platform/logger";
import {
  createApiKey,
  getProjectById,
  listApiKeysForProject,
} from "@/lib/platform/projects/queries";
import { createTokenBucketRateLimiter } from "@/lib/platform/rate-limit";
import { getSessionContext } from "@/lib/platform/session";
import { supportSessionActingAs } from "@/lib/platform/support-session";
import { trackProductEvent } from "@/lib/platform/telemetry";
import type { ConnectConsoleDeps } from "./console";
import type { ConnectLimiters, ConnectProject, ConnectRouteDeps } from "./handlers";
import {
  decideDevice,
  findConnectGrantBySecret,
  findPendingDevice,
  insertConnectGrant,
  lockConnectGrant,
  recordConnectKey,
  releaseConnectGrant,
} from "./queries";

/** The real effects of `ratel connect`: the database, the key path, the switch, the limits. */

const logger = getLogger("connect");

/**
 * Process-local token buckets, like every other limit here (`platform/rate-limit.ts`). A connect
 * code has 40 bits, so ten tries a minute from one address finds nothing in 15 minutes; one code
 * is tried at most five times a minute; the CLI polls a device every 5 seconds.
 */
const LIMITERS: ConnectLimiters = {
  claimPerSource: createTokenBucketRateLimiter({ limitPerMinute: 10, burst: 20 }),
  claimPerCode: createTokenBucketRateLimiter({ limitPerMinute: 5, burst: 5 }),
  devicePerSource: createTokenBucketRateLimiter({ limitPerMinute: 10, burst: 20 }),
  tokenPerDevice: createTokenBucketRateLimiter({ limitPerMinute: 20, burst: 6 }),
};

const enabledFor = (project: ConnectProject) =>
  featureEnabled("agentConnect", {
    organizationId: project.organizationId,
    projectId: project.id,
  });

export function connectRouteDeps(): ConnectRouteDeps {
  return {
    now: () => new Date(),
    baseUrl: BASE_URL,
    offForAll: () => featureOffForAll("agentConnect"),
    enabledFor,
    onboardingFor: (project) =>
      onboardingFlowEnabled({ organizationId: project.organizationId, projectId: project.id }),
    findBySecret: (hash, kind) => findConnectGrantBySecret(hash, kind),
    lock: (hash, kind, input) => lockConnectGrant(hash, kind, input),
    release: (grant) => releaseConnectGrant(grant),
    recordKey: (grantId, apiKeyId) => recordConnectKey(grantId, apiKeyId),
    // A machine claims the key, so the event is the project's, as for API-key surfaces.
    trackKeyCreated: (project, keyPrefix, access) =>
      trackProductEvent(
        "api_key_created",
        { orgId: project.organizationId, projectId: project.id },
        { key_prefix: keyPrefix, named: true, expires_in: "never", access },
      ),
    insert: (input) => insertConnectGrant(input),
    getProject: async (id) => {
      const project = await getProjectById(id);
      return project
        ? { id: project.id, name: project.name, organizationId: project.organizationId }
        : null;
    },
    issueKey: (input) =>
      issueProjectApiKey(input, {
        keyCreationRefusal: (organizationId, projectId) =>
          apiKeyCreationRefusal(organizationId, projectId),
        listApiKeysForProject,
        generateApiKey,
        createApiKey,
        keepApiKeySecret,
        logInfo: (fields, message) => logger.info(fields, message),
      }),
    limiters: LIMITERS,
    logWarn: (fields, message) => logger.warn(fields, message),
  };
}

export function connectConsoleDeps(): ConnectConsoleDeps {
  return {
    now: () => new Date(),
    findScope: async (projectId) => {
      const scope = await findProjectScope(projectId);
      if (!scope) return null;
      return {
        project: {
          id: scope.project.id,
          name: scope.project.name,
          organizationId: scope.project.organizationId,
        },
        userId: scope.user.externalId,
      };
    },
    currentUserId: async () => (await getSessionContext())?.user.externalId ?? null,
    actingAs: () => supportSessionActingAs(),
    enabledFor,
    keyCreationRefusal: (organizationId, projectId) =>
      apiKeyCreationRefusal(organizationId, projectId),
    insert: (input) => insertConnectGrant(input),
    findPendingDevice: (userCode, now) => findPendingDevice(userCode, now),
    decideDevice: (id, decision, now) => decideDevice(id, decision, now),
  };
}
