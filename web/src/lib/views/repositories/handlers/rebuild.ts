import { getLogger } from "@/lib/platform/logger";
import { parseGitHubEvent } from "../webhook";
import type { WebhookHandler } from "./types";

const logger = getLogger("repositories/rebuild");

/**
 * `push` and `pull_request`: starts the builds of the simulated sandboxes the change needs
 * (`builder/rebuild.ts`, decision rebuild-rule), for each flag-on project that links the
 * repository. Its answer adds `builds`; a project of a deployment with no builder says
 * `refused: "builder_unavailable"`.
 */
export const rebuildHandler: WebhookHandler = {
  events: ["push", "pull_request"],
  parse(name, payload) {
    const event = parseGitHubEvent(name, payload);
    if ("ignored" in event) return event;
    return {
      repositoryIds: [event.repositoryId],
      async handle({ links, deps }) {
        if (!deps.rebuild) return {};
        const builds: Array<{
          projectId: string;
          started: number;
          skipped: number;
          failed?: true;
          refused?: "builder_unavailable";
        }> = [];
        for (const link of links) {
          try {
            const outcome = await deps.rebuild(link, event);
            builds.push({
              projectId: link.projectId,
              started: outcome.started.length,
              skipped: outcome.skipped.length,
              ...(outcome.refused ? { refused: outcome.refused } : {}),
            });
          } catch (error) {
            // A failed rebuild (GitHub's comparison, the database) must not fail the delivery:
            // the other handlers, such as the before/after of a pull request, still run.
            const kind = error instanceof Error ? error.name : typeof error;
            logger.warn({ project_id: link.projectId, error_type: kind }, "rebuild failed");
            builds.push({ projectId: link.projectId, started: 0, skipped: 0, failed: true });
          }
        }
        return { builds };
      },
    };
  },
};
