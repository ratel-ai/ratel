import { notFound } from "next/navigation";
import { Suspense } from "react";
import { BackgroundPill } from "@/components/console/onboarding/flow/BackgroundPill";
import {
  OnboardingFlowSkeleton,
  OnboardingFlowView,
} from "@/components/console/onboarding/flow/OnboardingFlowView";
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
 * The onboarding flow after the project is named: one step at a time (`?step=<id>`, else the next
 * one), alone on the page, with where it sits in the flow under it. It reads `readOnboardingFlow`, the model the MCP
 * tool `onboarding_status` returns. Behind `onboardingFlow`; off, the page is not found. Outside
 * the console shell, like `/onboarding`. The header draws before any read.
 */
export default function OnboardingFlowPage(props: Props) {
  return (
    <main className="relative flex min-h-dvh items-start justify-center px-4 py-10 sm:px-6 sm:pt-[12vh] sm:pb-16">
      <OnboardingBackground />
      <div className="relative z-10 w-full">
        <Suspense fallback={<OnboardingFlowSkeleton />}>
          <FlowContent {...props} />
        </Suspense>
      </div>
    </main>
  );
}

async function FlowContent({ params, searchParams }: Props) {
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
  const Gate = ui?.ConsoleAccessGate;
  // The edition's backdrop follows the flow; it draws after the step, over the core's light.
  const Backdrop = ui?.OnboardingArt?.Backdrop ?? OnboardingBackground;
  const dashboard = projectRoot(project.id);

  const view = (
    <OnboardingFlowView
      flow={project.id}
      step={selected}
      closeHref={dashboard}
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
  );
  return (
    <>
      <Backdrop level={flowLevel(flow)} step={selected} />
      {/* Positioned, so it paints above the backdrop's fixed layer. */}
      <div className="relative">{Gate ? <Gate>{view}</Gate> : view}</div>
      <BackgroundPill
        current={selected}
        work={flow.steps.flatMap((step) => {
          const label = RUNNING_LABEL[step.id];
          return step.state === "running" && label
            ? [{ step: step.id, label, href: flowStepHref(project.id, step.id) }]
            : [];
        })}
      />
    </>
  );
}
