import { getLogger } from "@/lib/platform/logger";
import { reportServerException } from "@/lib/platform/telemetry";
import { type AlertDraftResult, draftAlert } from "@/lib/views/alerts/draft-actions";
import { type DraftResult, draftWidgets } from "@/lib/views/ask/draft";
import { ASK_MAX_WORDS } from "@/lib/views/ask/limits";
import { draftScorer, type ScorerDraftResult } from "@/lib/views/scorers/draft-actions";

/**
 * The starter setup of a new project from its description: a scorer, an alert and a dashboard,
 * drafted at the same time. Each is a draft only, under the limits of Ask in words; nothing is
 * saved. One failed draft leaves the others. The console asks for it through a route
 * (`/onboarding/<projectId>/starter-drafts`), not a Server Action: the browser sends Server Actions
 * one at a time, and these model calls would hold up the person's next clicks. An agent asks for
 * the same with `draft_scorer`, `draft_alert` and `draft_widgets`.
 */

export type StarterDraftsResult = {
  scorer: ScorerDraftResult;
  alert: AlertDraftResult;
  dashboard: DraftResult;
};

const NO_STARTER = { status: "invalid", message: "No draft." } as const;
const logger = getLogger("onboarding/starter-setup");

export async function draftStarters(
  subject: { projectId: string; actor: string },
  description: string,
): Promise<StarterDraftsResult> {
  const words = description.trim();
  const caller = { ...subject, surface: "console" as const };
  const dashboardWords = `A dashboard to watch this agent: ${words}`;
  const settled = await Promise.allSettled([
    draftScorer({ ...caller, words }),
    draftAlert({ ...caller, words }),
    draftWidgets({
      ...caller,
      content: "allowed",
      target: "dashboard",
      dashboardId: null,
      // The prefix only when it fits the limit of Ask in words.
      words: dashboardWords.length <= ASK_MAX_WORDS ? dashboardWords : words,
    }),
  ]);
  for (const result of settled) {
    if (result.status !== "rejected") continue;
    logger.error({ err: result.reason, projectId: subject.projectId }, "starter draft failed");
    reportServerException(result.reason, "system:onboarding", { operation: "starter_drafts" });
  }
  const [scorer, alert, dashboard] = settled;
  return {
    scorer: scorer.status === "fulfilled" ? scorer.value : NO_STARTER,
    alert: alert.status === "fulfilled" ? alert.value : NO_STARTER,
    dashboard: dashboard.status === "fulfilled" ? dashboard.value : NO_STARTER,
  };
}
