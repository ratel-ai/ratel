import { dashboardChoices } from "@/lib/console/onboarding/flow/dashboard-choices";
import { getDb } from "@/lib/platform/db/client";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";
import { askConfigured } from "@/lib/views/ask/model";
import { loadTemplateFacts, templateCards } from "@/lib/views/dashboards/templates/data";
import { DashboardPicker } from "./dashboard-picker";
import { StepPanelFrame } from "./frame";
import type { StepPanelProps } from "./types";

/**
 * The dashboards step, done in place: a dashboard drafted from the person's words first, then two
 * or three templates of the templates page (the ones the project's data fills first). Without a
 * model, the field names a dashboard that starts empty.
 */
export async function DashboardsStep({ project, step, nextHref }: StepPanelProps) {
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
  const describe = askConfigured() && !(await isRestrictedBySupportSession());
  return (
    <StepPanelFrame
      step={step}
      description="Keep the figures you check often on one page."
      done="This project already has a dashboard."
    >
      <DashboardPicker
        projectId={project.id}
        nextHref={nextHref}
        choices={choices}
        describe={describe}
      />
    </StepPanelFrame>
  );
}
