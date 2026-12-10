"use server";

import { askOverview } from "@/lib/agents/overview/actions";
import { slackSyncedCardStore } from "@/lib/agents/slack/synced-store";
import { createDrizzleApprovalStore } from "@/lib/agents/threads/approvals";
import { createDrizzleThreadStore } from "@/lib/agents/threads/store";
import { findProjectScope } from "@/lib/console/scope/project-scope";
import { scheduleProjectDrain } from "@/lib/jobs/route-helpers";
import { getDb } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { getSessionContext } from "@/lib/platform/session";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";
import { overviewSetupEnabled } from "@/lib/views/overview-layout/setup-gate";

const logger = getLogger("agents/overview-actions");

export type AskOverviewResult =
  | { ok: true; threadId: string; started: boolean }
  | { ok: false; error: string };

/**
 * Ask from the Overview (`overviewSetup`): an ask in the HUD, or an edit of one card (`replace`),
 * whose run makes that card's next version. The run ends with cards; the client polls the thread.
 */
export async function askOverviewAction(input: {
  projectId: string;
  text: string;
  cardIds?: string[];
  replace?: string;
}): Promise<AskOverviewResult> {
  try {
    const asked = await askOverview(input, {
      getSession: getSessionContext,
      findProjectScope: (projectId) => findProjectScope(projectId),
      enabled: (subject) => overviewSetupEnabled(subject),
      isRestricted: isRestrictedBySupportSession,
      store: createDrizzleThreadStore(getDb()),
      approvals: createDrizzleApprovalStore(getDb()),
      cards: slackSyncedCardStore(getDb()),
      scheduleRun: (projectId) => scheduleProjectDrain(projectId),
    });
    return asked.ok ? { ok: true, threadId: asked.threadId, started: asked.started } : asked;
  } catch (error) {
    logger.error({ err: error, project_id: input.projectId }, "overview_ask_failed");
    return { ok: false, error: "Could not ask the agent. Try again." };
  }
}
