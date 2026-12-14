import { composition } from "@/lib/composition/ports";
import { findProjectScope } from "@/lib/console/scope/project-scope";
import { isDbConfigured } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { setRequestLogContext, withRequestLog } from "@/lib/platform/request-log";
import { getSessionContext } from "@/lib/platform/session";
import {
  isRestrictedBySupportSession,
  SUPPORT_SESSION_RESTRICTED_MESSAGE,
} from "@/lib/platform/support-session";
import { trackServerEvent } from "@/lib/platform/telemetry";
import { loadBench } from "@/lib/synthesis/playground/catalog";
import { createFixedWindowQuota } from "@/lib/synthesis/playground/quota";
import { rankResponse } from "@/lib/synthesis/playground/rank-route";

const logger = getLogger("playground/rank");

/** Embedding-backed runs per user per hour: a blast-radius cap, see `quota.ts`. */
const EMBEDDING_RUNS_PER_HOUR = 120;
const embeddingQuota = createFixedWindowQuota(EMBEDDING_RUNS_PER_HOUR, 60 * 60 * 1000);

export const POST = withRequestLog(handlePost);

async function handlePost(request: Request): Promise<Response> {
  if (!isDbConfigured()) {
    return Response.json({ error: "No database connected." }, { status: 503 });
  }
  const session = await getSessionContext();
  const body: unknown = await request.json().catch(() => null);
  // Embeddings may cost money: a read-only session (support, or the open-source demo visitor)
  // ranks with BM25 only.
  const mode = body && typeof body === "object" ? (body as { mode?: unknown }).mode : undefined;
  if (mode !== undefined && mode !== "bm25" && (await isRestrictedBySupportSession())) {
    return Response.json({ error: SUPPORT_SESSION_RESTRICTED_MESSAGE }, { status: 403 });
  }
  return rankResponse(body, {
    getSession: async () =>
      session ? { userId: session.user.id, externalId: session.user.externalId } : null,
    // One organization per session: the project must be one of its projects.
    findProject: async (projectId) => {
      const scope = await findProjectScope(projectId);
      return scope ? { projectId: scope.project.id, organizationId: scope.organization.id } : null;
    },
    loadBench: (projectId) => loadBench(projectId, { includeSyncedTools: true }),
    provider: composition.embeddingProvider,
    quota: embeddingQuota,
    setLogContext: (context) => setRequestLogContext(request, context),
    logError: (fields, message) => logger.error(fields, message),
    trackRun: (properties, context) =>
      trackServerEvent("playground_run_completed", context, properties),
  });
}
