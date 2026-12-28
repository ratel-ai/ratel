import { notFound } from "next/navigation";
import { cache } from "react";
import type { ScorerItem } from "@/components/console/scorers/parts";
import { parseProjectUuid } from "@/lib/console/scope/cookie";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { definitionSummary, hasVerdict } from "@/lib/views/scorers/format";
import { loadScorerPicker, UNREAD_SCORERS } from "@/lib/views/scorers/picker";
import { getScorer, scorerSummaries } from "@/lib/views/scorers/store";
import { resolveScorersPage } from "./context";
import { loadTaskOptions } from "./tasks";

/**
 * The Scorers pages' reads, once per request (React `cache`): a page reads in more than one
 * Suspense (the header's name and actions, and the body), and each asks here for the same rows.
 */

const DAY_MS = 86_400_000;

/** The project's scorers as the pickers show them, or null without a database. */
export const readScorers = cache(async (projectId: string) => {
  const page = await resolveScorersPage(projectId);
  if (!page) return null;
  const data = await loadOrFallback({
    operation: "scorers_list",
    distinctId: `project:${page.projectId}`,
    fallback: UNREAD_SCORERS,
    load: () => loadScorerPicker(page.projectId),
  });
  return { projectId: page.projectId, data };
});

/**
 * One scorer as its page shows it, or null without a database; not found for an id that names no
 * scorer of the project. `now` is the request's, for the body's trend.
 */
export const readScorer = cache(async (projectId: string, scorerId: string) => {
  const page = await resolveScorersPage(projectId);
  if (!page) return null;
  const id = parseProjectUuid(scorerId);
  const scorer = id ? await getScorer(page.projectId, id) : null;
  if (!scorer) notFound();
  const now = new Date();
  const [summaries, tasks] = await Promise.all([
    scorerSummaries(page.projectId, new Date(now.getTime() - 7 * DAY_MS)),
    scorer.tasks?.length ? loadTaskOptions(page.projectId, scorer.tasks) : [],
  ]);
  const item: ScorerItem = {
    id: scorer.id,
    name: scorer.name,
    kind: scorer.kind,
    summary: definitionSummary(scorer),
    verdict: hasVerdict(scorer),
    sampleRate: scorer.sampleRate,
    tasks:
      scorer.tasks?.map((task) => ({
        id: task,
        name: tasks.find((option) => option.id === task)?.name ?? task,
      })) ?? null,
    enabled: scorer.enabled,
    week: summaries.get(scorer.id) ?? null,
  };
  return { projectId: page.projectId, scorer, item, now };
});
