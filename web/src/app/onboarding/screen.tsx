import dynamic from "next/dynamic";
import type { ComponentProps, ReactElement } from "react";
import { EditionCard } from "@/components/console/onboarding/setup/EditionCard";
import { setupCardId } from "@/lib/agents/cards/setup";
import { composition } from "@/lib/composition";
import type { SetupStep } from "@/lib/console/onboarding/plan/setup";
import { WelcomeCard } from "./WelcomeCard";

/* Loaded with their styles. */
const WelcomeLandscape = dynamic(() =>
  import("./WelcomeLandscape").then((module) => module.WelcomeLandscape),
);
const SetupDeckTable = dynamic(() =>
  import("@/components/console/onboarding/setup/SetupDeckCard").then((all) => all.SetupDeckTable),
);

/**
 * The page before the project exists, once `/onboarding` has read what it needs: one card alone,
 * the welcome card or a step that the edition put before it, over the landscape. The edition's access
 * gate is around all of it, as it is around the console.
 */
export async function onboardingScreen({
  step,
  place,
  total,
  organization,
  ...form
}: {
  step: SetupStep;
  /** Its place among the steps before the project, from one. */
  place: number;
  total: number;
  organization: NonNullable<ComponentProps<typeof WelcomeCard>["organization"]>;
  workspaceName: string | null;
}): Promise<ReactElement> {
  const ui = await composition.ui?.();
  const ConsoleAccessGate = ui?.ConsoleAccessGate;
  const Fields = ui?.OnboardingWelcomeFields;
  const { id, slug, name, isFirstProject } = organization;
  const editionCard = (
    <EditionCard
      parts={ui?.OnboardingCards?.[step.id]}
      props={{
        stepId: step.id,
        place: "before",
        organization: { id, slug },
        project: null,
        hasRun: false,
      }}
      card={{
        step: step.id,
        cardId: setupCardId(step.id),
        words: step.words,
        covers: step.covers,
        place,
        total,
        mood: "night",
      }}
    />
  );
  const welcomeCard = (
    <WelcomeCard
      {...form}
      words={step.words}
      organization={organization}
      fields={
        Fields ? (
          <Fields organization={{ id, slug, name }} firstProject={isFirstProject} />
        ) : undefined
      }
    />
  );
  const page = step.edition ? (
    <WelcomeLandscape wide>
      <SetupDeckTable>{editionCard}</SetupDeckTable>
    </WelcomeLandscape>
  ) : (
    welcomeCard
  );
  return ConsoleAccessGate ? <ConsoleAccessGate>{page}</ConsoleAccessGate> : page;
}
