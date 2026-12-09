import { featureEnabled, featureOffForAll } from "@/lib/platform/experimental-features";
import { getLogger } from "@/lib/platform/logger";
import { withRequestLog } from "@/lib/platform/request-log";
import { queueBeforeAfter } from "@/lib/views/repositories/before-after/store";
import { rebuild } from "@/lib/views/repositories/builder/wiring";
import { queueDetection } from "@/lib/views/repositories/code-agents/queue";
import { codeAgentFolders, insertGithubEvents } from "@/lib/views/repositories/events/store";
import { loadGitHubAppSettings } from "@/lib/views/repositories/github/settings";
import { handleWebhook } from "@/lib/views/repositories/receive";
import { sourceBuildTrigger } from "@/lib/views/repositories/source-build/wiring";
import {
  claimDelivery,
  linksForRepository,
  recordCommit,
  releaseDelivery,
} from "@/lib/views/repositories/store";

export const runtime = "nodejs";

const logger = getLogger("repositories/webhook");

/**
 * POST /api/v1/github/webhook: GitHub's deliveries for linked repositories (push, pull_request and
 * the events kept in `github_events`)
 * (RTL-408, `githubRepositories`). It authenticates by the delivery's signature, not a login or a
 * key, so it sits under `/api/v1` where a self-hosted proxy lets it through. 404 without
 * `GITHUB_WEBHOOK_SECRET` or with the flag off for everyone; see `lib/views/repositories/receive.ts`.
 */
export const POST = withRequestLog(async (request: Request) =>
  handleWebhook(request, {
    // The env's `GITHUB_WEBHOOK_SECRET`, else the secret of the App created in the console.
    secret: (await loadGitHubAppSettings()).webhookSecret,
    offForAll: () => featureOffForAll("githubRepositories"),
    linksForRepository: (id) => linksForRepository(id),
    enabled: (subject) => featureEnabled("githubRepositories", subject),
    recordCommit: (input) => recordCommit(input),
    queueDetection: (input) => queueDetection(input),
    queueBeforeAfter: (input) => queueBeforeAfter(input),
    rebuild: (link, event) => rebuild(link, event),
    sourceBuild: (link, event) => sourceBuildTrigger(link, event),
    storeEvents: (rows) => insertGithubEvents(rows),
    codeAgentFolders: (projectId, repositoryId) => codeAgentFolders(projectId, repositoryId),
    deliveries: {
      claim: (delivery, event) => claimDelivery(delivery, event),
      release: (delivery) => releaseDelivery(delivery),
    },
    onReceived: (result) => {
      if (result.status !== 202 || "ignored" in result.body) return;
      logger.info(
        {
          delivery: request.headers.get("x-github-delivery"),
          recorded: result.body.recorded.length,
          skipped: result.body.skipped.length,
        },
        "github_webhook_received",
      );
    },
  }),
);
