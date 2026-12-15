import { notFound } from "next/navigation";
import { withConsoleAccessGate } from "@/components/console/onboarding/flow/access-gate";
import { BackgroundPill } from "@/components/console/onboarding/flow/BackgroundPill";
import { OnboardingFlowView } from "@/components/console/onboarding/flow/OnboardingFlowView";
import { StepActions } from "@/components/console/onboarding/flow/StepActions";
import { STEP_PANELS } from "@/components/console/onboarding/flow/steps";
import { OnboardingBackground } from "@/components/console/onboarding/OnboardingBackground";
import { composition } from "@/lib/composition";
import { projectRoot } from "@/lib/console/navigation";
import { AGENT_HINT, RUNNING_LABEL, stepHref } from "@/lib/console/onboarding/flow/guidance";
import { flowForMember } from "@/lib/console/onboarding/flow/member";
import { skippable } from "@/lib/console/onboarding/flow/steps";
import {
  flowHref,
  flowLevel,
  flowStepHref,
  selectStep,
  stepAfter,
  stepBefore,
  stepPlace,
} from "@/lib/console/onboarding/flow/walk";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { apiUrl, BASE_URL } from "@/lib/platform/app-config";
import { dbConfigured } from "@/lib/platform/db/request";

export const metadata = { title: "Set up your project" };

// Not validated for instant navigation, like `/onboarding` and the console layout: the root layout
// blocks above every page (the edition's provider renders there, outside any `<Suspense>`), so
// Next cannot render this segment to check it. The page still draws its header first.
export const instant = false;

type Props = {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<{ step?: string | string[] }>;
};

/**
 * One step of the onboarding flow after the project is named (`?step=<id>`, else the next one),
 * in the card of the route's layout, which stays while the steps change. It reads
 * `readOnboardingFlow`, the model the MCP tool `onboarding_status` returns. Behind
 * `onboardingFlow`; off, the page is not found. Outside the console shell, like `/onboarding`.
 */
export default async function OnboardingFlowStepPage({ params, searchParams }: Props) {
  if (!(await dbConfigured())) notFound();
  const { projectId } = await params;
  const { project, organization, user } = await requireProjectScope(projectId);
  const flow = await flowForMember(project, user.externalId);
  if (!flow) notFound();

  const selected = selectStep(flow, (await searchParams).step);
  const state = flow.steps.find((step) => step.id === selected)?.state ?? "todo";
  const before = stepBefore(flow, selected);
  const after = stepAfter(flow, selected);
  const Panel = STEP_PANELS[selected];
  const ui = await composition.ui?.();
  // The edition's backdrop follows the flow; it draws over the core's light, under the card.
  const Backdrop = ui?.OnboardingArt?.Backdrop ?? OnboardingBackground;
  const dashboard = projectRoot(project.id);

  // Gated here, not only in the layout: the layout's gate does not hold back this page's payload.
  return withConsoleAccessGate(
    <>
      {/* In the card's box but fixed to the page: a layer under the card. */}
      <div className="fixed inset-0 -z-10">
        <Backdrop level={flowLevel(flow)} step={selected} />
      </div>
      <OnboardingFlowView
        step={selected}
        place={stepPlace(flow, selected)}
        guide={{ intro: false, text: AGENT_HINT[selected] }}
        panel={
          <Panel
            project={{ id: project.id, name: project.name, slug: project.slug }}
            organization={organization}
            step={{ id: selected, state }}
            nextHref={after ? flowStepHref(project.id, after) : flowHref(project.id)}
            consoleHref={stepHref(selected, {
              projectId: project.id,
              organizationSlug: organization.slug,
            })}
            ratelUrl={BASE_URL}
            ingestUrl={apiUrl("/traces")}
          />
        }
        actions={
          <StepActions
            projectId={project.id}
            step={selected}
            state={state}
            skippable={skippable(selected)}
            prevHref={before ? flowStepHref(project.id, before) : null}
            nextHref={after ? flowStepHref(project.id, after) : null}
            dashboardHref={dashboard}
          />
        }
      />
      <BackgroundPill
        current={selected}
        work={flow.steps.flatMap((step) => {
          const label = RUNNING_LABEL[step.id];
          return step.state === "running" && label
            ? [{ step: step.id, label, href: flowStepHref(project.id, step.id) }]
            : [];
        })}
      />
    </>,
  );
}
