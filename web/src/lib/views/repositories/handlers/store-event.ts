import { getLogger } from "@/lib/platform/logger";
import { GITHUB_EVENT_NAMES, normalizeGithubEvent } from "../events/normalize";
import { eventRow, payloadDeliveryId } from "../events/rows";
import type { GithubEventInput } from "../events/store";
import type { WebhookHandler } from "./types";

const logger = getLogger("repositories/store-event");

/**
 * Every kept event (`events/normalize.ts`: push, pull_request, pull_request_review, release,
 * deployment, deployment_status, workflow_run, check_suite): stores one normalized `github_events`
 * row per flag-on project that links the repository, once per delivery. A push's row names the
 * code agents whose folders its commits touch. A failed store never fails the delivery. Its answer
 * adds `events`.
 */
export const storeEventHandler: WebhookHandler = {
  events: Object.keys(GITHUB_EVENT_NAMES),
  parse(name, payload) {
    const event = normalizeGithubEvent(name, payload);
    if ("ignored" in event) return event;
    return {
      repositoryIds: [event.repositoryId],
      async handle({ delivery, links, deps }) {
        if (!deps.storeEvents) return {};
        const deliveryId = delivery ?? payloadDeliveryId(name, payload);
        try {
          const rows: GithubEventInput[] = [];
          for (const link of links) {
            const agents =
              event.paths && event.paths.length > 0 && deps.codeAgentFolders
                ? await deps.codeAgentFolders(link.projectId, event.repositoryId)
                : [];
            rows.push(eventRow(event, link.projectId, deliveryId, agents));
          }
          const stored = await deps.storeEvents(rows);
          return { events: { type: event.type, stored } };
        } catch (error) {
          // The other handlers of the delivery (commits, builds, checks) still count.
          const kind = error instanceof Error ? error.name : typeof error;
          logger.warn({ event: name, error_type: kind }, "github event not stored");
          return { events: { type: event.type, stored: 0, failed: true } };
        }
      },
    };
  },
};
