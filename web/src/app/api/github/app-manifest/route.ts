import { findProjectScope } from "@/lib/console/scope/project-scope";
import { projectSettingsRoot } from "@/lib/console/settings/tabs";
import { isDbConfigured } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { withRequestLog } from "@/lib/platform/request-log";
import { getSessionContext } from "@/lib/platform/session";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";
import {
  completeManifest,
  manifestCallbackDeps,
  repositoriesOffForAll,
} from "@/lib/views/repositories";

export const runtime = "nodejs";

const logger = getLogger("repositories/app-manifest");

/** What the person reads when the creation is refused. Never the reason's details. */
const REFUSALS: Record<number, string> = {
  400: "This link is not valid or has expired. Start again from Settings > Repositories.",
  401: "Sign in to Ratel, then start again from Settings > Repositories.",
  403: "Only an organization admin creates the GitHub App.",
  404: "Not found.",
  502: "GitHub did not return the App. Start again from Settings > Repositories.",
};

/**
 * GET /api/github/app-manifest: GitHub sends the admin here after they create the App from the
 * manifest (`lib/views/repositories/github/manifest.ts`), with a one-time `code` and the signed
 * `state`. A signed-in admin who started the flow gets the App's credentials stored sealed, then
 * goes back to Settings > Repositories to install it. 404 with `githubRepositories` off.
 */
export const GET = withRequestLog(async (request: Request) => {
  if (!isDbConfigured() || repositoriesOffForAll()) return respond(404, REFUSALS[404]);
  try {
    if (await isRestrictedBySupportSession()) return respond(403, REFUSALS[403]);
    const query = new URL(request.url).searchParams;
    const session = await getSessionContext();
    const result = await completeManifest(
      {
        state: query.get("state"),
        code: query.get("code"),
        sessionUserId: session?.user.id ?? null,
      },
      manifestCallbackDeps(async (userId, projectId) => {
        const scope = await findProjectScope(projectId);
        return scope !== null && scope.user.id === userId && scope.role === "admin";
      }),
    );
    if (!result.ok) {
      logger.info({ reason: result.reason }, "github_app_manifest_refused");
      return respond(result.status, REFUSALS[result.status] ?? REFUSALS[404]);
    }
    logger.info({ app_id: result.app.appId, owner: result.app.owner }, "github_app_created");
    // Relative: behind a proxy the request's own address is the container's.
    return respond(
      303,
      null,
      `${projectSettingsRoot(result.projectId)}/repositories?github_app=created`,
    );
  } catch (error) {
    logger.error(
      { error: error instanceof Error ? error.name : "unknown" },
      "github app manifest failed",
    );
    return respond(500, "Ratel could not store the GitHub App. Try again.");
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
