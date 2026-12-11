import { dashboardChoices } from "@/lib/console/onboarding/flow/dashboard-choices";
import { flowHref } from "@/lib/console/onboarding/flow/walk";
import { getDb } from "@/lib/platform/db/client";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { loadTemplateFacts, templateCards } from "@/lib/views/dashboards/templates/data";
import { DashboardPicker } from "./dashboard-picker";
import { StepPanelFrame } from "./frame";
import type { StepPanelProps } from "./types";

/**
 * The dashboards step, done in place: a template the project's data fills (the templates page's
 * facts), or one of the person's own, started empty.
 */
export async function DashboardsStep({ project, step }: StepPanelProps) {
  const choices =
    step.state === "done"
      ? []
      : await loadOrFallback({
          operation: "onboarding_dashboard_choices",
          distinctId: `project:${project.id}`,
          fallback: [],
          load: async () =>
            dashboardChoices(templateCards(await loadTemplateFacts(project.id, getDb()))),
        });
  return (
    <StepPanelFrame
      step={step}
      description="Keep the figures you check often on one page."
      done="This project already has a dashboard."
    >
      <DashboardPicker projectId={project.id} nextHref={flowHref(project.id)} choices={choices} />
    </StepPanelFrame>
  );
}
