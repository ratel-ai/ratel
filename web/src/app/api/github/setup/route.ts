import { isDbConfigured } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { withRequestLog } from "@/lib/platform/request-log";
import { getSessionContext } from "@/lib/platform/session";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";
import {
  completeSetup,
  githubAuthorizeLink,
  setupCallbackDeps,
  setupLanding,
} from "@/lib/views/repositories";

const logger = getLogger("repositories/setup");

/** What the person reads when the setup is refused. Never the reason's details. */
const REFUSALS: Record<number, string> = {
  400: "This install link is not valid or has expired. Start again from the project settings.",
  401: "Sign in to Ratel, then start again from the project settings.",
  403: "You cannot connect this installation to this organization. Your GitHub account must have access to it.",
  404: "Not found.",
};

/**
 * GET /api/github/setup: GitHub sends the person here after they install the Ratel GitHub App,
 * after they change an installation that exists (`Configure`, `setup_action=update`), and after
 * they authorize the App (`Use an existing installation`), with an OAuth `code`, the signed
 * `state` of the link and, after an install or an update, `installation_id`
 * (`lib/views/repositories/setup.ts` checks them). The installation is connected to the project's
 * organization. Granted, the person goes back to the state's `returnTo` when `safeReturnTo`
 * passes it (the sandbox wizard), else to the project's Repositories page to pick repositories.
 * Without a code, the person goes through GitHub's authorization first; without an installation,
 * to the Repositories page to pick one of theirs.
 */
export const GET = withRequestLog(async (request: Request) => {
  if (!isDbConfigured()) return respond(404, REFUSALS[404]);
  try {
    if (await isRestrictedBySupportSession()) return respond(403, REFUSALS[403]);
    const query = new URL(request.url).searchParams;
    const session = await getSessionContext();
    const result = await completeSetup(
      {
        state: query.get("state"),
        code: query.get("code"),
        installationId: query.get("installation_id"),
        setupAction: query.get("setup_action"),
        sessionUserId: session?.user.id ?? null,
      },
      await setupCallbackDeps(),
    );
    if (!result.ok) {
      logger.info({ reason: result.reason }, "github_setup_refused");
      return respond(result.status, REFUSALS[result.status] ?? REFUSALS[404]);
    }
    if (result.kind === "updated") {
      logger.info({ setup_action: "update" }, "github_setup_updated");
      return respond(303, null, "/");
    }
    if (result.kind === "authorize") {
      const authorize = await githubAuthorizeLink(result.state);
      logger.info({ setup_action: query.get("setup_action") }, "github_setup_authorize");
      return authorize ? respond(303, null, authorize) : respond(404, REFUSALS[404]);
    }
    if (result.kind === "choose") {
      logger.info({ project_id: result.projectId }, "github_setup_offered");
      const offer = new URLSearchParams({ offer: result.offerId });
      return respond(303, null, `/project/${result.projectId}/settings/repositories?${offer}`);
    }
    logger.info(
      {
        project_id: result.projectId,
        installation_id: result.installationId,
        setup_action: query.get("setup_action"),
      },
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
