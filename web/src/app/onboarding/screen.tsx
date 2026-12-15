import type { ComponentProps, ReactElement } from "react";
import { FLOW_MAIN } from "@/components/console/onboarding/flow/OnboardingFlowView";
import { OnboardingBackground } from "@/components/console/onboarding/OnboardingBackground";
import { composition } from "@/lib/composition";
import { CreateProjectForm } from "./CreateProjectForm";

/**
 * The first-run screen around the naming step, once `/onboarding` has read what it needs: the
 * edition's backdrop (upstream's Lightfall streaks), else the core's soft light, and the edition's
 * access gate around all of it, as it wraps the console.
 */
export async function onboardingScreen(
  form: ComponentProps<typeof CreateProjectForm>,
): Promise<ReactElement> {
  const ui = await composition.ui?.();
  const ConsoleAccessGate = ui?.ConsoleAccessGate;
  const Backdrop = ui?.OnboardingArt?.Backdrop ?? OnboardingBackground;
  const page = (
    <main className={FLOW_MAIN}>
      <Backdrop level={0} step="name" />
      {/* The naming step; the flow's steps follow at `/onboarding/<projectId>`. */}
      <div className="relative z-10 w-full">
        <CreateProjectForm {...form} />
      </div>
    </main>
  );
  return ConsoleAccessGate ? <ConsoleAccessGate>{page}</ConsoleAccessGate> : page;
}
