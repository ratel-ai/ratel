import type { OnboardingFlow, OnboardingStepId } from "./steps";
import { flowStepHref } from "./walk";

/**
 * The closing screen of the first run as data: one row for each thing that is set, and one that
 * waits while the first run of the person's agent is still to come. Only what happened is
 * listed: a step the person passed by has no row, since the screen is no second checklist. Slack
 * and GitHub are the exception: each is offered as a row to connect from here.
 */

export type ReadyRow = {
  id: string;
  /**
   * done: it is set. waiting: it comes by itself, or by the person's agent. offer: a connection
   * the person can make from here, or leave for later.
   */
  state: "done" | "waiting" | "offer";
  label: string;
  /** For the row that waits on the person: where to do it, and the word for the link. */
  href?: string;
  action?: string;
};

const DONE_LABEL: Partial<Record<OnboardingStepId, string>> = {
  backfill: "Past runs imported",
  dashboards: "Dashboard added",
  alert: "Alert added",
};

const CONNECTION = { slack: "Slack", github: "GitHub" } as const;

const RUNNING_ROW: Partial<Record<OnboardingStepId, string>> = {
  backfill: "Importing past runs",
};

export function readyRows(
  project: { id: string; name: string },
  flow: OnboardingFlow,
  /** The only trace so far is the console's test trace: the agent itself is not connected. */
  testOnly = false,
): ReadyRow[] {
  const state = (id: OnboardingStepId) => flow.steps.find((step) => step.id === id)?.state;
  const traces = state("traces");
  const rows: ReadyRow[] = [{ id: "project", state: "done", label: `Project ${project.name}` }];
  if (traces === "done" && !testOnly) {
    rows.push({ id: "traces", state: "done", label: "Your agent's runs are coming in" });
  } else if (traces) {
    rows.push({
      id: "traces",
      state: "waiting",
      label: "Waiting for your agent's first run",
      href: flowStepHref(project.id, "traces"),
      action: "Connect",
    });
  }
  for (const id of ["backfill", "dashboards", "alert"] as const) {
    const done = DONE_LABEL[id];
    const running = RUNNING_ROW[id];
    if (state(id) === "done" && done) rows.push({ id, state: "done", label: done });
    else if (state(id) === "running" && running)
      rows.push({ id, state: "waiting", label: running });
  }
  // The two connections that take one click each: offered here, where the walk ends, instead of
  // as steps of their own. Only where this install can make them (the flow then has the step).
  for (const id of ["slack", "github"] as const) {
    const at = state(id);
    const name = CONNECTION[id];
    if (at === "done") rows.push({ id, state: "done", label: `${name} connected` });
    else if (at === "todo" || at === "skipped")
      rows.push({
        id,
        state: "offer",
        label: name,
        href: flowStepHref(project.id, id),
        action: "Connect",
      });
  }
  return rows;
}

/** The screen's title: set once runs come in, else what is still missing in a word. */
export function readyTitle(flow: OnboardingFlow, testOnly = false): string {
  const tracesIn = flow.steps.some((step) => step.id === "traces" && step.state === "done");
  return tracesIn && !testOnly ? "You're set" : "Almost there";
}
