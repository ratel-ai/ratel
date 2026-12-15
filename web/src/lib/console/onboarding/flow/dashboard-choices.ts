import type { TemplateCard } from "@/lib/views/dashboards/templates/types";

/** A template the step proposes, and what its data lacks (empty when the data fills it). */
export type DashboardChoice = { id: string; name: string; description: string; missing: string[] };

/** The templates the step shows under its describe field: a short pick, not the catalog. */
export const SHOWN_TEMPLATES = 3;

/** The longest title the step makes from the person's words. */
const TITLE_FROM_WORDS = 60;

/**
 * The dashboard templates the onboarding step proposes under its describe field, at most
 * `SHOWN_TEMPLATES`: the templates page's, but for one that asks for a property first; the ones the
 * project's data fills first, each other one with what it lacks (the templates page's `missing`).
 * A template without its data still works: its widgets fill in once the data arrives.
 */
export function dashboardChoices(cards: readonly TemplateCard[]): DashboardChoice[] {
  const shown = cards.filter((card) => !card.property);
  return [...shown.filter((card) => card.has), ...shown.filter((card) => !card.has)]
    .map(({ id, name, description, has, missing }) => ({
      id,
      name,
      description,
      missing: has ? [] : [...missing],
    }))
    .slice(0, SHOWN_TEMPLATES);
}

/** The name of a dashboard the person starts empty; null when there is none. */
export function ownDashboardName(text: string): string | null {
  const name = text.trim();
  return name === "" ? null : name;
}

/**
 * A title for a dashboard described in words: the first line, its first letter upper case, cut at
 * a word to `TITLE_FROM_WORDS` characters. The person can change it before the dashboard is made.
 */
export function dashboardTitleFrom(words: string): string {
  const line = words.trim().split("\n")[0]?.trim() ?? "";
  if (!line) return "";
  const cut =
    line.length <= TITLE_FROM_WORDS
      ? line
      : line.slice(0, TITLE_FROM_WORDS + 1).replace(/\s+\S*$/, "") ||
        line.slice(0, TITLE_FROM_WORDS);
  return cut.charAt(0).toUpperCase() + cut.slice(1);
}
