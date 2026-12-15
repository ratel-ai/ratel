import { notFound } from "next/navigation";
import { type ReactNode, Suspense } from "react";
import {
  FLOW_MAIN,
  OnboardingFlowFrame,
  OnboardingFlowSkeleton,
  OnboardingStepPending,
} from "@/components/console/onboarding/flow/OnboardingFlowView";
import { OnboardingBackground } from "@/components/console/onboarding/OnboardingBackground";
import { composition } from "@/lib/composition";
import { projectRoot } from "@/lib/console/navigation";
import { onboardingFlowEnabled } from "@/lib/console/onboarding/flow/gate";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { dbConfigured } from "@/lib/platform/db/request";

// Not validated for instant navigation, like the page: the root layout blocks above every page.
export const instant = false;

type Props = { children: ReactNode; params: Promise<{ projectId: string }> };

/**
 * The frame of the onboarding flow after the project is named: the page, its backdrop and the
 * card. A layout, so the card stays mounted while `?step=` changes (Next mounts the page again for
 * each one): only the step's content changes in it (`StepMotion`). The step's Suspense is here
 * too: while the next step loads, the step shown stays, live, instead of an empty card. Behind
 * `onboardingFlow`, like the page; off, the route is not found.
 */
export default function OnboardingFlowLayout({ children, params }: Props) {
  return (
    <main className={FLOW_MAIN}>
      <OnboardingBackground />
      <div className="relative w-full">
        <Suspense fallback={<OnboardingFlowSkeleton />}>
          <FlowFrameGate params={params}>{children}</FlowFrameGate>
        </Suspense>
      </div>
    </main>
  );
}

async function FlowFrameGate({ children, params }: Props) {
  if (!(await dbConfigured())) notFound();
  const { projectId } = await params;
  const { project, user } = await requireProjectScope(projectId);
  const on = await onboardingFlowEnabled({
    organizationId: project.organizationId,
    projectId: project.id,
    actor: user.externalId,
  });
  if (!on) notFound();
  const ui = await composition.ui?.();
  const Gate = ui?.ConsoleAccessGate;
  const frame = (
    <OnboardingFlowFrame flow={project.id} closeHref={projectRoot(project.id)}>
      <Suspense fallback={<OnboardingStepPending />}>{children}</Suspense>
    </OnboardingFlowFrame>
  );
  return Gate ? <Gate>{frame}</Gate> : frame;
}
