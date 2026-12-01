import { decideCommit, parseGitHubEvent } from "../webhook";
import type { WebhookHandler } from "./types";

/**
 * `pull_request` (opened, synchronize, reopened, ready_for_review): queues the before/after of
 * the head commit (`queueBeforeAfter`) for each flag-on project whose link takes pull requests. A
 * pull request from a fork gets no run and no comment: its code would run with the project's
 * sandbox secrets (decision before-after). Its answer adds `beforeAfter`.
 */
export const beforeAfterHandler: WebhookHandler = {
  events: ["pull_request"],
  parse(name, payload) {
    const event = parseGitHubEvent(name, payload);
    if ("ignored" in event) return event;
    if (event.kind !== "pull_request" || event.pullRequest === null || event.baseSha === null) {
      return { ignored: "not a pull request" };
    }
    if (event.fromFork) return { ignored: "pull requests from forks are ignored" };
    const { pullRequest, baseSha } = event;
    return {
      repositoryIds: [event.repositoryId],
      async handle({ links, deps }) {
        if (!deps.queueBeforeAfter) return {};
        const beforeAfter: Array<{ projectId: string; jobId: string }> = [];
        for (const link of links) {
          const decision = decideCommit(link, event);
          // The commit handler already names the projects it skips, with why.
          if (decision.action === "skip") continue;
          const { id } = await deps.queueBeforeAfter({
            projectId: link.projectId,
            repositoryId: event.repositoryId,
            pullRequest,
            headSha: event.sha,
            baseSha,
          });
          beforeAfter.push({ projectId: link.projectId, jobId: id });
        }
        return { beforeAfter };
      },
    };
  },
};
