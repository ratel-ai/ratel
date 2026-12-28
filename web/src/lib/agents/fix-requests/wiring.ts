import { createAgentCardsService } from "@/lib/agents/cards/core-service";
import { syncCardToSlack } from "@/lib/agents/slack/deliver";
import { slackSyncDeps } from "@/lib/agents/slack/synced-store";
import { getDb } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { getOrganizationByProjectId } from "@/lib/platform/organizations";
import { autoTestFixes, liveFixTestDeps } from "@/lib/views/fix-tests/wiring";
import { loadFixes } from "@/lib/views/fixes/load";
import { liveCatalogPublisher } from "@/lib/views/prompt-edits/wiring";
import type { DecideDeps } from "./decide";
import { loadFixFacts, stateOf } from "./inputs";
import type { ReconcileDeps } from "./reconcile";
import type { FixRequestRow } from "./schema";

/** The fix requests wired to the database, the fixes, the cards and Slack (RTL-2302). */

const logger = getLogger("fix-requests");

export function liveReconcileDeps(): ReconcileDeps {
  const db = getDb();
  return {
    db,
    async loadFixes(projectId) {
      const organization = await getOrganizationByProjectId(projectId);
      if (!organization)
        return { open: [], failed: ["craft", "issue", "rewrite", "intent", "session"] };
      const model = await loadFixes({ projectId, organization, topics: false });
      return { open: model.open, failed: model.failed };
    },
    cards: createAgentCardsService(),
    now: () => new Date(),
    // RTL-2304: a prompt edit is tested in its sandbox eval before a person is asked.
    autoTest: (projectId, subjects) => autoTestFixes(projectId, subjects, liveFixTestDeps(db)),
  };
}

export function liveDecideDeps(
  refusal?: (request: FixRequestRow) => Promise<string | null>,
): DecideDeps {
  const db = getDb();
  return {
    db,
    currentKey: async (projectId, fixId) => {
      try {
        return stateOf({ id: fixId, aliases: [] }, await loadFixFacts(projectId, db)).key;
      } catch (err) {
        logger.error({ err, project_id: projectId }, "fix_request_key_read_failed");
        return null;
      }
    },
    ...(refusal ? { refusal } : {}),
    publisher: liveCatalogPublisher(db),
    // The card's Slack message shows the decision; a failed sync leaves the decision as it is.
    afterCardChange: async (card) => {
      try {
        await syncCardToSlack(card, slackSyncDeps(db));
      } catch (err) {
        logger.warn({ err, card_id: card.id }, "fix_request_card_sync_failed");
      }
    },
    now: () => new Date(),
  };
}
