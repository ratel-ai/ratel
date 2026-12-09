import { findProjectScope } from "@/lib/console/scope/project-scope";
import { isDbConfigured } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { withRequestLog } from "@/lib/platform/request-log";
import { getSessionContext } from "@/lib/platform/session";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";
import {
  completeSetup,
  configuredGitHubApp,
  repositoriesEnabledForProject,
  repositoriesOffForAll,
  setupLanding,
} from "@/lib/views/repositories";
import { grantInstallation } from "@/lib/views/repositories/store";
import { setupStateSecret } from "@/lib/views/repositories/wiring";

export const runtime = "nodejs";

const logger = getLogger("repositories/setup");

/** What the person reads when the setup is refused. Never the reason's details. */
const REFUSALS: Record<number, string> = {
  400: "This install link is not valid or has expired. Start again from the project settings.",
  401: "Sign in to Ratel, then start again from the project settings.",
  403: "You cannot connect this installation to this project.",
  404: "Not found.",
};

/**
 * GET /api/github/setup: GitHub sends the person here after they install the Ratel GitHub App,
 * with `installation_id`, an OAuth `code` and the signed `state` of the install link
 * (`lib/views/repositories/setup.ts` checks them). Granted, the person goes back to the state's
 * `returnTo` when `safeReturnTo` passes it (the sandbox wizard), else to the project's Repositories
 * page to pick repositories. 404 with `githubRepositories` off.
 */
export const GET = withRequestLog(async (request: Request) => {
  if (!isDbConfigured() || repositoriesOffForAll()) return respond(404, REFUSALS[404]);
  try {
    if (await isRestrictedBySupportSession()) return respond(403, REFUSALS[403]);
    const query = new URL(request.url).searchParams;
    const session = await getSessionContext();
    const secret = await setupStateSecret();
    const result = await completeSetup(
      {
        state: query.get("state"),
        code: query.get("code"),
        installationId: query.get("installation_id"),
        sessionUserId: session?.user.id ?? null,
      },
      {
        secret,
        app: configuredGitHubApp(),
        enabled: (projectId) => repositoriesEnabledForProject(projectId),
        isMember: async (userId, projectId) => {
          const scope = await findProjectScope(projectId);
          return scope !== null && scope.user.id === userId;
        },
        grantInstallation: (input) => grantInstallation(input),
      },
    );
    if (!result.ok) {
      logger.info({ reason: result.reason }, "github_setup_refused");
      return respond(result.status, REFUSALS[result.status] ?? REFUSALS[404]);
    }
    logger.info(
      { project_id: result.projectId, installation_id: result.installationId },
      "github_setup_granted",
    );
    // Relative: behind a proxy the request's own address is the container's.
    return respond(
      303,
      null,
      setupLanding(result.projectId, result.installationId, result.returnTo),
    );
  } catch (error) {
    logger.error({ error: error instanceof Error ? error.name : "unknown" }, "github setup failed");
    return respond(500, "The GitHub setup failed. Try again.");
  }
});

/** Never stored, and the address with the code is never a referrer. */
function respond(status: number, body: string | null, location?: string): Response {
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
