import { getLogger } from "@/lib/platform/logger";
import { parseGitHubEvent } from "../webhook";
import type { WebhookHandler } from "./types";

const logger = getLogger("repositories/source-build");

/**
 * `push` and `pull_request`: starts the source builds of the `Build on Ratel` agents that the change
 * touches (`source-build/triggers.ts`), for each flag-on project that links the repository. Its
 * answer adds `sourceBuilds`. It runs before the before/after, which waits for these builds.
 */
export const sourceBuildHandler: WebhookHandler = {
  events: ["push", "pull_request"],
  parse(name, payload) {
    const event = parseGitHubEvent(name, payload);
    if ("ignored" in event) return event;
    return {
      repositoryIds: [event.repositoryId],
      async handle({ links, deps }) {
        if (!deps.sourceBuild) return {};
        const sourceBuilds: Array<{ projectId: string; started: number; failed?: true }> = [];
        for (const link of links) {
          try {
            const outcome = await deps.sourceBuild(link, event);
            sourceBuilds.push({ projectId: link.projectId, started: outcome.started.length });
          } catch (error) {
            // A failed start must not fail the delivery: the other handlers still run.
            const kind = error instanceof Error ? error.name : typeof error;
            logger.warn(
              { project_id: link.projectId, error_type: kind },
              "source build not started",
            );
            sourceBuilds.push({ projectId: link.projectId, started: 0, failed: true });
          }
        }
        return { sourceBuilds };
      },
    };
  },
};
