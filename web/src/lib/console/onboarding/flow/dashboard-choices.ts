import type { TemplateCard } from "@/lib/views/dashboards/templates/types";

/** A template the step proposes, and what its data lacks (empty when the data fills it). */
export type DashboardChoice = { id: string; name: string; description: string; missing: string[] };

/**
 * The dashboard templates the onboarding step proposes: the templates page's, but for one that
 * asks for a property first; the ones the project's data fills first, each other one with what it
 * lacks (the templates page's `missing`). A template without its data still works: its widgets
 * fill in once the data arrives.
 */
export function dashboardChoices(cards: readonly TemplateCard[]): DashboardChoice[] {
  const shown = cards.filter((card) => !card.property);
  return [...shown.filter((card) => card.has), ...shown.filter((card) => !card.has)].map(
    ({ id, name, description, has, missing }) => ({
      id,
      name,
      description,
      missing: has ? [] : [...missing],
    }),
  );
}

/** The name of a dashboard the person starts empty; null when there is none. */
export function ownDashboardName(text: string): string | null {
  const name = text.trim();
  return name === "" ? null : name;
}
