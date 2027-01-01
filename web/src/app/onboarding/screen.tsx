import dynamic from "next/dynamic";
import type { ComponentProps, ReactElement } from "react";
import { EditionCard } from "@/components/console/onboarding/setup/EditionCard";
import { setupCardId } from "@/lib/agents/cards/setup";
import { composition } from "@/lib/composition";
import type { SetupCount, SetupStep } from "@/lib/console/onboarding/plan/setup";
import { FreshVisit } from "./FreshVisit";
import { WelcomeCard } from "./WelcomeCard";

/** Loaded with its styles. */
const SetupPage = dynamic(() => import("./SetupPage").then((module) => module.SetupPage));

/**
 * The page before the project exists, once `/onboarding` has read what it needs: one card alone,
 * the welcome card or a step that the edition put before it. The edition's access gate is around all
 * of it, as it is around the console.
 */
export async function onboardingScreen({
  step,
  progress,
  organization,
  ...form
}: {
  step: SetupStep;
  /** Its place in the setup, from one. */
  progress: SetupCount;
  organization: NonNullable<ComponentProps<typeof WelcomeCard>["organization"]>;
  workspaceName: string | null;
}): Promise<ReactElement> {
  const ui = await composition.ui?.();
  const ConsoleAccessGate = ui?.ConsoleAccessGate;
  const Fields = ui?.OnboardingWelcomeFields;
  const { id, slug, name, isFirstProject } = organization;
  const card = {
    step: step.id,
    cardId: setupCardId(step.id),
    words: step.words,
    covers: step.covers,
    place: progress.index,
    total: progress.total,
    mood: "night",
  } as const;
  const stepCard = step.edition ? (
    <EditionCard
      parts={ui?.OnboardingCards?.[step.id]}
      props={{
        stepId: step.id,
        place: "before",
        organization: { id, slug },
        project: null,
        hasRun: false,
      }}
      card={card}
    />
  ) : (
    <WelcomeCard
      {...form}
      card={card}
      progress={progress}
      organization={organization}
      fields={
        Fields ? (
          <Fields organization={{ id, slug, name }} firstProject={isFirstProject} />
        ) : undefined
      }
    />
  );
  const page = (
    <FreshVisit>
      {step.edition ? <SetupPage progress={progress}>{stepCard}</SetupPage> : stepCard}
    </FreshVisit>
  );
  return ConsoleAccessGate ? <ConsoleAccessGate>{page}</ConsoleAccessGate> : page;
}
