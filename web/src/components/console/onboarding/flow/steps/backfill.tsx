import { composition } from "@/lib/composition";
import { getAgentHealthLimits } from "@/lib/platform/entitlements";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { windowOptionsForPlan } from "@/lib/readings/trace-signals/view";
import { StepPanelFrame } from "./frame";
import type { StepPanelProps } from "./types";

/**
 * Past runs read from another product: the edition's importer (`EditionUi.HealthImports`). The
 * flow hides this step in an edition without one; a failed read of the imports shows the link to
 * the console page instead of the importer.
 */
export async function BackfillStep({ project, organization, step, consoleHref }: StepPanelProps) {
  const slot = (await composition.ui?.())?.HealthImports;
  const imports = slot
    ? await loadOrFallback({
        operation: "onboarding_backfill_imports",
        distinctId: `project:${project.id}`,
        fallback: null,
        load: () => slot.load(project.id),
      })
    : null;
  return (
    <StepPanelFrame
      step={step}
      description="Import your agent's past runs from the product that holds them, so Agent health has a history from day one."
      done="The past runs are imported."
      link={!slot || !imports ? { label: "Open the project", href: consoleHref } : undefined}
    >
      {slot && imports ? (
        <slot.Importer
          projectId={project.id}
          windowOptions={windowOptionsForPlan(
            getAgentHealthLimits(organization).agentHealthWindowDays,
          )}
          initialImports={imports.list}
          variant="history"
          contactUrl={imports.contactUrl}
          readingBuilding={false}
        />
      ) : null}
    </StepPanelFrame>
  );
}
