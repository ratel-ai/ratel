import type { TemplateCard } from "@/lib/views/dashboards/templates/types";

/** How many templates the step shows: a short choice, not the templates page. */
const MAX_CHOICES = 4;

export type DashboardChoice = { id: string; name: string; description: string };

/**
 * The dashboard templates the onboarding step proposes: the ones the project's data fills (the
 * templates page's `has`), never one that asks for a property first, at most four.
 */
export function dashboardChoices(cards: readonly TemplateCard[]): DashboardChoice[] {
  return cards
    .filter((card) => card.has && !card.property)
    .slice(0, MAX_CHOICES)
    .map(({ id, name, description }) => ({ id, name, description }));
}

/** The name of a dashboard the person starts empty; null when there is none. */
export function ownDashboardName(text: string): string | null {
  const name = text.trim();
  return name === "" ? null : name;
}
