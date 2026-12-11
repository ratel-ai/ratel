import { notFound } from "next/navigation";
import { Suspense } from "react";
import {
  OnboardingFlowSkeleton,
  OnboardingFlowView,
} from "@/components/console/onboarding/flow/OnboardingFlowView";
import { isSoloStyle, SoloStep } from "@/components/console/onboarding/flow/SoloStep";
import { StepActions } from "@/components/console/onboarding/flow/StepActions";
import { STEP_PANELS } from "@/components/console/onboarding/flow/steps";
import { OnboardingBackground } from "@/components/console/onboarding/OnboardingBackground";
import { composition } from "@/lib/composition";
import { projectRoot } from "@/lib/console/navigation";
import { stepHref } from "@/lib/console/onboarding/flow/guidance";
import { flowForMember } from "@/lib/console/onboarding/flow/member";
import { skippable } from "@/lib/console/onboarding/flow/steps";
import {
  flowStepHref,
  selectStep,
  stepAfter,
  stepperItems,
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
  searchParams: Promise<{
    step?: string | string[];
    ui?: string | string[];
    panel?: string | string[];
  }>;
};

/**
 * The onboarding flow after the project is named: one step at a time (`?step=<id>`, else the next
 * one), beside a stepper of the flow's steps. It reads `readOnboardingFlow`, the model the MCP
 * tool `onboarding_status` returns. Behind `onboardingFlow`; off, the page is not found. Outside
 * the console shell, like `/onboarding`. The header draws before any read.
 */
export default function OnboardingFlowPage(props: Props) {
  return (
    <main className="relative flex min-h-dvh items-start justify-center px-4 py-10 sm:py-16">
      <Suspense fallback={<OnboardingBackground />}>
        <Backdrop />
      </Suspense>
      <div className="relative z-10 w-full">
        <Suspense fallback={<OnboardingFlowSkeleton />}>
          <FlowContent {...props} />
        </Suspense>
      </div>
    </main>
  );
}

/** The edition's backdrop (upstream's streaks), else the core's soft light. */
async function Backdrop() {
  const art = (await composition.ui?.())?.OnboardingArt;
  const Art = art?.Backdrop ?? OnboardingBackground;
  return <Art />;
}

async function FlowContent({ params, searchParams }: Props) {
  if (!(await dbConfigured())) notFound();
  const { projectId } = await params;
  const { project, organization, user } = await requireProjectScope(projectId);
  const flow = await flowForMember(project, user.externalId);
  if (!flow) notFound();

  const query = await searchParams;
  const selected = selectStep(flow, query.step);
  const ui = typeof query.ui === "string" ? query.ui : undefined;
  const progressStyle = ui === "bar" || ui === "phases" || ui === "menu" ? ui : undefined;
  const panelStyle =
    query.panel === "preview" || query.panel === "inline" || query.panel === "combo"
      ? query.panel
      : undefined;
  const state = flow.steps.find((step) => step.id === selected)?.state ?? "todo";
  const after = stepAfter(flow, selected);
  const Panel = STEP_PANELS[selected];
  const edition = await composition.ui?.();
  const Gate = edition?.ConsoleAccessGate;

  const solo = isSoloStyle(ui) ? ui : undefined;
  const panel = (
    <Panel
      project={{ id: project.id, name: project.name, slug: project.slug }}
      organization={organization}
      step={{ id: selected, state }}
      consoleHref={stepHref(selected, {
        projectId: project.id,
        organizationSlug: organization.slug,
      })}
      ratelUrl={BASE_URL}
      ingestUrl={apiUrl("/traces")}
      panelStyle={panelStyle}
    />
  );
  const actions = (
    <StepActions
      projectId={project.id}
      step={selected}
      state={state}
      skippable={skippable(selected)}
      nextHref={after ? flowStepHref(project.id, after) : null}
      dashboardHref={projectRoot(project.id)}
      quiet={solo !== undefined}
    />
  );
  const index = flow.steps.findIndex((step) => step.id === selected);
  const before = index > 0 ? flow.steps[index - 1]?.id : undefined;
  const view = solo ? (
    <SoloStep
      style={solo}
      projectName={project.name}
      dashboardHref={projectRoot(project.id)}
      index={index + 1}
      total={flow.steps.length}
      prevHref={before ? flowStepHref(project.id, before) : null}
      nextHref={after ? flowStepHref(project.id, after) : null}
      panel={panel}
      actions={actions}
    />
  ) : (
    <OnboardingFlowView
      projectId={project.id}
      projectName={project.name}
      items={stepperItems(flow, selected)}
      progressStyle={progressStyle}
      panel={panel}
      actions={actions}
    />
  );
  return Gate ? <Gate>{view}</Gate> : view;
}
