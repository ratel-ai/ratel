import { parseGitHubEvent } from "../webhook";
import type { WebhookHandler } from "./types";

/**
 * `push` to a link's default branch: queues the detection of the repository's code agents at the
 * pushed commit (`queueDetection`), for each flag-on project that links it. Its answer adds
 * `detections`.
 */
export const detectOnPushHandler: WebhookHandler = {
  events: ["push"],
  parse(name, payload) {
    const event = parseGitHubEvent(name, payload);
    if ("ignored" in event) return event;
    return {
      repositoryIds: [event.repositoryId],
      async handle({ links, deps }) {
        if (!deps.queueDetection) return {};
        const detections: Array<{ projectId: string; jobId: string }> = [];
        for (const link of links) {
          if (event.branch !== link.defaultBranch) continue;
          const { id } = await deps.queueDetection({
            projectId: link.projectId,
            repositoryId: event.repositoryId,
            sha: event.sha,
          });
          detections.push({ projectId: link.projectId, jobId: id });
        }
        return { detections };
      },
    };
  },
};
