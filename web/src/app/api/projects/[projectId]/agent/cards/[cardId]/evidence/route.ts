import { agentCardEvidence } from "@/lib/agents/cards/evidence";
import { cardEvidenceReadsFor } from "@/lib/agents/cards/evidence-reads";
import { cardActionDeps } from "@/lib/agents/cards/wiring";
import { findProjectScope } from "@/lib/console/scope/project-scope";
import { isDbConfigured } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { setRequestLogContext, withRequestLog } from "@/lib/platform/request-log";
import { getSessionContext } from "@/lib/platform/session";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";
import { memberCardLook } from "@/lib/views/home/card-look-gate";

const logger = getLogger("agents/card-evidence-route");

/**
 * GET /api/projects/:projectId/agent/cards/:cardId/evidence: the data beside a card's message, for
 * a member who sees the card. A read; no product event. A route and not a server action: a browser
 * runs the actions of a page one at a time, and a slow chart must not hold back an Accept.
 */
export const GET = withRequestLog(handleGet);

async function handleGet(
  request: Request,
  context: { params: Promise<{ projectId: string; cardId: string }> },
): Promise<Response> {
  if (!isDbConfigured()) return Response.json({ ok: false }, { status: 404 });
  const { projectId, cardId } = await context.params;
  const deps = cardActionDeps(
    {
      getSession: getSessionContext,
      findProjectScope: (id) => findProjectScope(id),
      isRestricted: isRestrictedBySupportSession,
    },
    "ui",
    // A read approves nothing.
    async () => null,
  );
  try {
    const reads = cardEvidenceReadsFor(
      async () => (await getSessionContext())?.user.externalId ?? null,
    );
    const look = await memberCardLook(projectId, await findProjectScope(projectId));
    const read = await agentCardEvidence({ projectId, cardId }, deps, reads, look);
    if (!read.ok) return Response.json({ ok: false }, { status: 404 });
    setRequestLogContext(request, { project_id: projectId });
    return Response.json({ ok: true, evidence: read.evidence });
  } catch (error) {
    logger.error(
      { err: error, project_id: projectId, card_id: cardId },
      "card_evidence_read_failed",
    );
    return Response.json({ ok: false }, { status: 500 });
  }
}
