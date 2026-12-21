import { cache } from "react";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { dbConfigured } from "@/lib/platform/db/request";
import { getAgentHealthLimits } from "@/lib/platform/entitlements";
import { parseWindowDays, windowOptionsForPlan } from "@/lib/readings/trace-signals/view";
import { loadPageProgress } from "@/lib/views/freshness/page";
import { parseFilters, selfCorrectionsHref } from "@/lib/views/health/self-corrections/paths";

/**
 * Self-corrections' reads, once per request (React `cache`): the header's actions (the window
 * links, the analysis status) and the body each ask here for the same scope and progress.
 */

type Search = Record<string, string | string[] | undefined>;

/** The project, its window and filters, or null without a database. */
export const readSelfCorrectionsScope = cache(async (projectId: string, search: Search) => {
  if (!(await dbConfigured())) return null;
  const { project, organization } = await requireProjectScope(projectId);
  const limits = getAgentHealthLimits(organization);
  const windowDays = parseWindowDays(search.days, limits.agentHealthWindowDays);
  const filters = parseFilters(search);
  const windows = windowOptionsForPlan(limits.agentHealthWindowDays)
    .filter((option) => !option.locked)
    .map((option) => ({
      href: selfCorrectionsHref(project.id, { days: option.days, filters }),
      label: `${option.days} days`,
      active: option.days === windowDays,
    }));
  return { project, organization, windowDays, filters, windows };
});

/** Where the readings behind the page stand (RC-210). */
export const readSelfCorrectionsProgress = cache((projectId: string) =>
  loadPageProgress(projectId, "self_corrections"),
);
