import { getLogger } from "@/lib/platform/logger";
import { getOrganizationByProjectId } from "@/lib/platform/organizations";
import { listEvalBadges } from "@/lib/views/eval-gate/service";
import type { FixCardVisual } from "@/lib/views/fix-requests/card-visual";
import { fixRequestsEnabled } from "@/lib/views/fix-requests/gate";
import { loadFixes } from "@/lib/views/fixes/load";
import { clickHouseFailedRuns } from "@/lib/views/prompt-edits/adapters/failed-runs";
import { type CardVisualDeps, fixCardVisuals } from "./card-visuals";
import { loadFixStages } from "./view";

/** The card faces of linked fixes (RTL-2306) wired to the fixes, their stages, simulations and spans. */

const logger = getLogger("fix-requests/card-visuals");

export function liveCardVisualDeps(): CardVisualDeps {
  return {
    enabled: (projectId) => fixRequestsEnabled({ projectId }),
    async fixes(projectId) {
      const organization = await getOrganizationByProjectId(projectId);
      if (!organization) return [];
      return (await loadFixes({ projectId, organization, topics: false })).open;
    },
    stages: (projectId, fixes) => loadFixStages(projectId, fixes),
    badges: (projectId) => listEvalBadges(projectId),
    failedRuns: (projectId, since, limit) =>
      clickHouseFailedRuns().failedRuns(projectId, since, limit),
    now: () => new Date(),
    onError: (err) => logger.error({ err }, "fix_card_visuals_read_failed"),
  };
}

/** The faces of the cards that link a fix, by fix id. */
export function liveFixFaces(
  projectId: string,
  cards: Parameters<typeof fixCardVisuals>[1],
): Promise<Map<string, FixCardVisual>> {
  return fixCardVisuals(projectId, cards, liveCardVisualDeps());
}
