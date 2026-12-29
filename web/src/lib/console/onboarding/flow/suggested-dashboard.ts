import type { TemplateCard } from "@/lib/views/dashboards/templates/types";

/**
 * The dashboard that "Add dashboard" makes on the first run's card: the first template that the
 * project's data fills, else the first one, whose widgets fill in once the data arrives. Never one
 * that asks for a property first.
 */
export function suggestedDashboard(cards: readonly TemplateCard[]): TemplateCard | undefined {
  const ready = cards.filter((card) => !card.property);
  return ready.find((card) => card.has) ?? ready[0];
}
