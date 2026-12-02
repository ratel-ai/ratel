import { type CardStore, createDrizzleCardStore } from "@/lib/agents/cards/store";
import { agentsEnabled } from "@/lib/agents/gate";
import { getDb } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { deploymentOrigin } from "@/lib/views/slack/app";
import { slackWorkspace } from "@/lib/views/slack/workspace";
import { type SyncDeps, syncCardToSlack, withSlackSync } from "./deliver";
import { createDrizzleSlackCardStore } from "./store";

const logger = getLogger("agents/slack");

/** The card store whose every change reaches the card's Slack message. */
export function slackSyncedCardStore(db: ReturnType<typeof getDb> = getDb()): CardStore {
  return withSlackSync(createDrizzleCardStore(db), (card) =>
    syncCardToSlack(card, slackSyncDeps(db)),
  );
}

export function slackSyncDeps(db: ReturnType<typeof getDb> = getDb()): SyncDeps {
  return {
    store: createDrizzleSlackCardStore(db),
    workspace: slackWorkspace(),
    enabled: (card) =>
      agentsEnabled({
        projectId: card.projectId,
        organizationId: card.organizationId,
        actor: `project:${card.projectId}`,
      }).catch(() => false),
    origin: deploymentOrigin(),
    log: (fields, event) => logger.warn(fields, event),
  };
}
