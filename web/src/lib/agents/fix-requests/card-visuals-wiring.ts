import { getLogger } from "@/lib/platform/logger";
import { getOrganizationByProjectId, type Organization } from "@/lib/platform/organizations";
import { listEvalBadges } from "@/lib/views/eval-gate/service";
import type { FixCardVisual } from "@/lib/views/fix-requests/card-visual";
import { fixRequestsEnabled } from "@/lib/views/fix-requests/gate";
import { sessionFixesEnabled } from "@/lib/views/fixes/gate";
import { loadFixes } from "@/lib/views/fixes/load";
import { sessionIssueAgentEnabled } from "@/lib/views/health/issue-judge/gate";
import { clickHouseFailedRuns } from "@/lib/views/prompt-edits/adapters/failed-runs";
import { type CardVisualDeps, fixCardVisuals, fixIdsOf } from "./card-visuals";
import { loadFixStages } from "./view";

/** The card faces of linked fixes (RTL-2306) wired to the fixes, their stages, simulations and spans. */

const logger = getLogger("fix-requests/card-visuals");

/** The switches the fixes behind the faces depend on, as this request has them. */
type FaceFlags = { promptEdits: boolean; sessionIssues: boolean; agentFixes: boolean };

export function liveCardVisualDeps(organization: Organization, flags: FaceFlags): CardVisualDeps {
  return {
    // `liveFixFaces` asked before it looked for kept faces.
    enabled: async () => true,
    async fixes(projectId) {
      const model = await loadFixes({
        projectId,
        organization,
        topics: false,
        deps: {
          promptEditsEnabled: async () => flags.promptEdits,
          sessionIssuesEnabled: async () => flags.sessionIssues,
          provenFixesEnabled: async () => flags.sessionIssues,
          agentFixesEnabled: async () => flags.agentFixes,
        },
      });
      return model.open;
    },
    stages: (projectId, fixes) => loadFixStages(projectId, fixes),
    badges: (projectId) => listEvalBadges(projectId),
    failedRuns: (projectId, since, limit) =>
      clickHouseFailedRuns().failedRuns(projectId, since, limit),
    now: () => new Date(),
    onError: (err) => logger.error({ err }, "fix_card_visuals_read_failed"),
  };
}

/**
 * How long the faces of a project's cards are kept. The Needs you widget lists the cards every
 * 30 s and on each action; a face reads the fixes, their stages and the window's runs, so one read
 * serves the polls of a minute. A face only shows: the decision reads the fix again.
 */
const FACES_TTL_MS = 60_000;
const MAX_CACHED = 200;
const cache = new Map<string, { at: number; faces: Map<string, FixCardVisual> }>();

/** The faces of the cards that link a fix, by fix id; kept a minute per project, flags and fix list. */
export async function liveFixFaces(
  projectId: string,
  cards: Parameters<typeof fixCardVisuals>[1],
  now: () => number = Date.now,
): Promise<Map<string, FixCardVisual>> {
  const ids = [...new Set(cards.flatMap(fixIdsOf))].sort();
  if (ids.length === 0 || !(await fixRequestsEnabled({ projectId }))) return new Map();
  const organization = await getOrganizationByProjectId(projectId).catch((err: unknown) => {
    logger.error({ err }, "fix_card_visuals_read_failed");
    return null;
  });
  if (!organization) return new Map();
  // An edition can decide a switch for each request: faces are shared only where all are the same.
  const flags = await faceFlags(projectId, organization);
  const key = [projectId, JSON.stringify(flags), ...ids].join("\n");
  const kept = cache.get(key);
  if (kept && now() - kept.at < FACES_TTL_MS) return kept.faces;
  const faces = await fixCardVisuals(projectId, cards, liveCardVisualDeps(organization, flags));
  if (cache.size >= MAX_CACHED) cache.clear();
  cache.set(key, { at: now(), faces });
  return faces;
}

/** Each switch once per read, so the faces are of the values they are kept under. Not read is off. */
async function faceFlags(projectId: string, organization: Organization): Promise<FaceFlags> {
  const [promptEdits, sessionIssues, agentFixes] = await Promise.all([
    fixRequestsEnabled({ projectId, organizationId: organization.id }),
    sessionFixesEnabled(organization),
    sessionIssueAgentEnabled(organization),
  ]);
  return { promptEdits, sessionIssues, agentFixes };
}
