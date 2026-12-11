import { findProjectScope } from "@/lib/console/scope/project-scope";
import { isDbConfigured } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { withRequestLog } from "@/lib/platform/request-log";
import { reportServerException } from "@/lib/platform/telemetry";
import { releaseContextFor, releaseServiceDeps } from "@/lib/views/repositories";

const logger = getLogger("repositories/release-context-route");

/**
 * The release an Agent health issue started with (RAT-2206): `?at=<ISO time>`, the issue's first
 * sighting. Read when the issue opens. `context` is null when the project links no repository,
 * the flag is off, or no release came before. Owned: the project comes from the console scope.
 */
export const GET = withRequestLog(handleGet);

async function handleGet(
  request: Request,
  context: { params: Promise<{ projectId: string }> },
): Promise<Response> {
  const { projectId } = await context.params;
  if (!isDbConfigured()) return Response.json({ ok: true, context: null });
  const scope = await findProjectScope(projectId);
  if (!scope) return Response.json({ ok: false, message: "Not found." }, { status: 404 });
  const at = new URL(request.url).searchParams.get("at") ?? "";
  try {
    const release = await releaseContextFor(scope.project.id, at, releaseServiceDeps());
    return Response.json({ ok: true, context: release });
  } catch (error) {
    logger.error({ err: error, projectId: scope.project.id }, "release context failed");
    reportServerException(error, scope.organization.id, {
      route: "release-context",
      projectId: scope.project.id,
    });
    return Response.json({ ok: false, message: "This release isn't available." }, { status: 500 });
  }
}
