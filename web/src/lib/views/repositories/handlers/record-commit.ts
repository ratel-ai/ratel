import { decideCommit, parseGitHubEvent } from "../webhook";
import type { RecordedCommit, SkippedProject, WebhookHandler } from "./types";

/**
 * `push` and `pull_request`: records the commit a delivery names as `queued`, for each linked
 * project whose link takes it (`decideCommit`). A commit is recorded once per project.
 */
export const recordCommitHandler: WebhookHandler = {
  events: ["push", "pull_request"],
  parse(name, payload) {
    const event = parseGitHubEvent(name, payload);
    if ("ignored" in event) return event;
    return {
      repositoryIds: [event.repositoryId],
      async handle({ links, deps }) {
        const recorded: RecordedCommit[] = [];
        const skipped: SkippedProject[] = [];
        for (const link of links) {
          const decision = decideCommit(link, event);
          if (decision.action === "skip") {
            skipped.push({ projectId: link.projectId, reason: decision.reason });
            continue;
          }
          const status = "queued";
          const { id, created } = await deps.recordCommit({
            projectId: link.projectId,
            repositoryId: event.repositoryId,
            sha: event.sha,
            baseSha: event.baseSha,
            branch: event.branch,
            pullRequest: event.pullRequest,
            title: event.title,
            author: event.author,
            status,
            reason: null,
          });
          recorded.push({ projectId: link.projectId, commitId: id, status, created });
        }
        return { recorded, skipped };
      },
    };
  },
};
