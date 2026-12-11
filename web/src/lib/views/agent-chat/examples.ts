/**
 * Short examples of what to ask the agent on the page the member is on, shown as chips in the
 * floating composer. Some ask a question; some (`acts`) have the agent do something on the page,
 * as filter, open or switch the time range, so a member learns that it can. A click works with
 * the member here (interactive mode), the mode in which the agent may act on the page.
 */
export type PageExample = {
  /** The chip, a few words. */
  label: string;
  /** What the chip sends. */
  prompt: string;
  /** The agent does something on the page, not only answers. */
  acts: boolean;
};

const ask = (label: string, prompt = label): PageExample => ({ label, prompt, acts: false });
const act = (label: string, prompt = label): PageExample => ({ label, prompt, acts: true });

/** By the page's first segment (`pageIdentity`'s id: `traces`, `dashboards/:id`, …). */
const BY_SECTION: Record<string, readonly PageExample[]> = {
  overview: [
    ask("What changed today?", "What changed in the last 24 hours?"),
    act("Open the slowest trace", "Open the slowest trace of the last 24 hours."),
    ask("Which tools fail most?"),
  ],
  traces: [
    act("Show only failed sessions", "Filter this page to the failed sessions."),
    ask("Why do sessions fail?", "Why did the failed sessions in view fail?"),
    act("Open the most expensive", "Open the most expensive trace in view."),
  ],
  explore: [
    ask("Explain this chart", "What am I looking at in this chart?"),
    act("Last 24 hours", "Switch this page to the last 24 hours."),
    act("Add an error-rate panel", "Add a panel that shows the error rate over time."),
  ],
  dashboards: [
    ask("Explain this dashboard", "What does this dashboard tell me right now?"),
    act("Add an error-rate widget", "Add a widget with the error rate by tool to this dashboard."),
    act("Last 7 days", "Switch this dashboard to the last 7 days."),
  ],
  health: [
    ask("What hurts the score most?"),
    act("Open the worst trace", "Open the trace that hurts the health score most."),
    ask("What should I fix first?"),
  ],
  alerts: [
    ask("Which alert is noisy?", "Which alert fires too often, and why?"),
    act("Alert on errors over 5%", "Create an alert when the error rate goes over 5%."),
    ask("What fired this week?"),
  ],
};

const ANYWHERE: readonly PageExample[] = [
  ask("What am I looking at?"),
  act("Take me to failing traces", "Open the traces page filtered to failed sessions."),
  ask("What needs me?"),
];

/** Three examples for the page; the general ones on a page without its own. */
export function pageExamples(pageId: string | null): readonly PageExample[] {
  const section = pageId?.split("/")[0] ?? "";
  return BY_SECTION[section] ?? ANYWHERE;
}

/**
 * The box's placeholder on each page: what the agent can do *here*, with a concrete verb, so a
 * member knows it acts on the page as well as answers.
 */
const PLACEHOLDER_BY_SECTION: Record<string, string> = {
  overview: "Ask, or rearrange this page…",
  traces: "Ask about these traces, or filter them for you…",
  explore: "Ask about this chart, or change what it shows…",
  dashboards: "Ask about this dashboard, or add a widget…",
  health: "Ask about your agent's health, or open what hurts it…",
  alerts: "Ask about your alerts, or add one…",
};

const PLACEHOLDER_ANYWHERE = "Ask about this page, or tell me what to change…";

/** The placeholder for the page; the general one on a page without its own. */
export function pagePlaceholder(pageId: string | null): string {
  const section = pageId?.split("/")[0] ?? "";
  return PLACEHOLDER_BY_SECTION[section] ?? PLACEHOLDER_ANYWHERE;
}
