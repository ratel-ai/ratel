import { getConfig } from "@/config";
import { agentsEnabled } from "@/lib/agents/gate";
import { composition } from "@/lib/composition/ports";
import { findProjectScope } from "@/lib/console/scope/project-scope";
import { isDbConfigured } from "@/lib/platform/db/client";
import { featureEnabled } from "@/lib/platform/experimental-features";
import { getLogger } from "@/lib/platform/logger";
import { secretBoxConfigured } from "@/lib/platform/secret-box";
import { getSessionContext } from "@/lib/platform/session";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";
import { trackServerEvent } from "@/lib/platform/telemetry";
import { slackCaller } from "@/lib/views/slack/api";
import { slackAppOf, slackLinkRedirectUrl, slackRedirectUrl } from "@/lib/views/slack/app";
import type { InstallDeps } from "@/lib/views/slack/install";
import type { LinkDeps } from "@/lib/views/slack/link";
import {
  getSlackConnection,
  saveSlackConnection,
  saveSlackUserLink,
} from "@/lib/views/slack/store";

const logger = getLogger("slack/install");

export function installDeps(): InstallDeps {
  const slackUrl = getConfig().slack.url;
  return {
    getSession: getSessionContext,
    findProjectScope: (projectId) => findProjectScope(projectId),
    isRestricted: isRestrictedBySupportSession,
    role: async (projectId) => (await findProjectScope(projectId))?.role ?? null,
    app: (organizationId) => slackAppOf(organizationId),
    connection: (organizationId) => getSlackConnection(organizationId),
    editionOwned: composition.slackApp !== undefined,
    canSeal: secretBoxConfigured,
    agents: (subject) => agentsEnabled(subject),
    call: slackCaller(slackUrl),
    save: (connection) => saveSlackConnection(connection),
    observe: async (fields) => {
      logger.info(fields, "slack_install_finished");
      await trackServerEvent(
        "feature.slack.install_finished",
        { externalId: fields.actor, projectId: fields.project_id, orgId: fields.organization_id },
        fields,
      );
    },
    redirectUrl: slackRedirectUrl(),
    slackUrl,
    directMessages: (organizationId) => featureEnabled("githubRepositories", { organizationId }),
  };
}

export function linkDeps(): LinkDeps {
  const slackUrl = getConfig().slack.url;
  return {
    getSession: getSessionContext,
    isRestricted: isRestrictedBySupportSession,
    enabled: (subject) => agentsEnabled(subject),
    connection: (organizationId) => getSlackConnection(organizationId),
    app: (organizationId) => slackAppOf(organizationId),
    call: slackCaller(slackUrl),
    save: (link) => saveSlackUserLink(link),
    observe: async (fields) => {
      logger.info(fields, "slack_link_finished");
      await trackServerEvent(
        "feature.slack.link_finished",
        { externalId: fields.actor, orgId: fields.organization_id },
        fields,
      );
    },
    redirectUrl: slackLinkRedirectUrl(),
    slackUrl,
  };
}

/** Never stored, and the address with the code is never a referrer. */
export function respond(status: number, body: string | null, location?: string): Response {
  return new Response(body, {
    status,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      ...(location ? { location } : {}),
    },
  });
}

/** Catches everything: an error that reached Next would be reported with the request's query. */
export async function guarded(work: () => Promise<Response>): Promise<Response> {
  if (!isDbConfigured()) return respond(503, "No database is connected.");
  try {
    return await work();
  } catch (error) {
    logger.error(
      { error: error instanceof Error ? error.name : "unknown" },
      "slack install failed",
    );
    return respond(500, "The Slack install failed. Try again.");
  }
}
