import { loadAlertForm } from "@/app/(console)/project/[projectId]/alerts/form-data";
import { PropertyChoicesProvider } from "@/components/console/properties/PropertyChoicesProvider";
import { ScorerPickerProvider } from "@/components/console/scorers/ScorerPickerProvider";
import { createDrizzleSlackCardStore } from "@/lib/agents/slack/store";
import { loadAlertBaseline } from "@/lib/console/onboarding/flow/alert-baseline";
import { type AlertBaseline, alertStarters } from "@/lib/console/onboarding/flow/alert-starters";
import { findProjectScope } from "@/lib/console/scope/project-scope";
import { getDb } from "@/lib/platform/db/client";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { EMPTY_TRACE_FILTER_FACETS } from "@/lib/synthesis/traces/trace-filters";
import { listDestinations } from "@/lib/views/alerts/destinations";
import { getSlackConnection } from "@/lib/views/slack/store";
import { AlertPicker, type AlertTarget } from "./alert-picker";
import { StepPanelFrame } from "./frame";
import type { StepPanelProps } from "./types";

/**
 * The alert step, done in place: a ready-made alert at about twice what the project does now
 * where its last week makes a base, and always the person's own, with what the alerts page's
 * fields read (filter values, scorers, properties). It posts to the project's
 * destinations, or else to the Slack channel the slack step chose.
 */
export async function AlertStep({ project, organization, step, nextHref }: StepPanelProps) {
  const done = step.state === "done";
  const [baseline, target, form] = done
    ? [NO_NUMBERS, null, null]
    : await Promise.all([
        loadOrFallback({
          operation: "onboarding_alert_baseline",
          distinctId: `project:${project.id}`,
          fallback: NO_NUMBERS,
          load: () => loadAlertBaseline(project.id),
        }),
        loadOrFallback({
          operation: "onboarding_alert_target",
          distinctId: `project:${project.id}`,
          fallback: null,
          load: () => alertTarget(project.id),
        }),
        loadOrFallback({
          operation: "onboarding_alert_form",
          distinctId: `project:${project.id}`,
          fallback: null,
          load: () => loadAlertForm({ projectId: project.id, organizationId: organization.id }),
        }),
      ]);
  return (
    <StepPanelFrame
      step={step}
      description="Hear when errors, cost or slow runs cross a line."
      done="This project already has an alert."
    >
      {form ? (
        <ScorerPickerProvider projectId={project.id} data={form.scorers}>
          <PropertyChoicesProvider
            projectId={project.id}
            choices={form.properties}
            usage={form.usage}
          >
            <AlertPicker
              projectId={project.id}
              nextHref={nextHref}
              starters={alertStarters(baseline)}
              facets={form.form.facets}
              target={target}
            />
          </PropertyChoicesProvider>
        </ScorerPickerProvider>
      ) : (
        <AlertPicker
          projectId={project.id}
          nextHref={nextHref}
          starters={alertStarters(baseline)}
          facets={EMPTY_TRACE_FILTER_FACETS}
          target={target}
        />
      )}
    </StepPanelFrame>
  );
}

const NO_NUMBERS: AlertBaseline = { errorRate: null, dailyCost: null, p95Ms: null };

async function alertTarget(projectId: string): Promise<AlertTarget | null> {
  const destinations = await listDestinations(projectId);
  if (destinations.length > 0) {
    return {
      kind: "destinations",
      ids: destinations.map((destination) => destination.id),
      label: destinations.map((destination) => destination.name).join(", "),
    };
  }
  const scope = await findProjectScope(projectId);
  if (!scope) return null;
  const connection = await getSlackConnection(scope.organization.id);
  if (!connection || connection.lost) return null;
  const channel = await createDrizzleSlackCardStore(getDb()).channel(projectId);
  return channel
    ? { kind: "channel", channelId: channel.channelId, label: `#${channel.channelName}` }
    : null;
}
