import { BadgerMark } from "@ratel/design-system/badger-mark";
import dynamic from "next/dynamic";
import type { ComponentProps, ReactElement } from "react";
import { CardLookProvider } from "@/components/console/agent/CardLook";
import { OnboardingBackground } from "@/components/console/onboarding/OnboardingBackground";
import { EditionCard } from "@/components/console/onboarding/setup/EditionCard";
import { setupCardId } from "@/lib/agents/cards/setup";
import { composition } from "@/lib/composition";
import type { SetupCount, SetupStep } from "@/lib/console/onboarding/plan/setup";
import type { CardLook } from "@/lib/contracts/card-look";
import { FreshVisit } from "./FreshVisit";
import { WelcomeCard } from "./WelcomeCard";

/** Only the look `deck` loads it, with its styles. */
const SetupPage = dynamic(() => import("./SetupPage").then((module) => module.SetupPage));

/**
 * The page before the project exists, once `/onboarding` has read what it needs: one card alone,
 * the welcome card or a step that the edition put before it. The edition's backdrop is behind it,
 * else the core's, and its access gate is around all of it, as it is around the console.
 */
export async function onboardingScreen({
  step,
  progress,
  organization,
  look,
  ...form
}: {
  step: SetupStep;
  /** Its place in the setup, from one. */
  progress: SetupCount;
  organization: NonNullable<ComponentProps<typeof WelcomeCard>["organization"]>;
  workspaceName: string | null;
  /** The look of the cards; `plain` when absent. */
  look?: CardLook;
}): Promise<ReactElement> {
  const ui = await composition.ui?.();
  const ConsoleAccessGate = ui?.ConsoleAccessGate;
  const Backdrop = ui?.OnboardingArt?.Backdrop ?? OnboardingBackground;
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
  const page =
    look === "deck" ? (
      <CardLookProvider look={look}>
        <FreshVisit>
          {step.edition ? <SetupPage progress={progress}>{stepCard}</SetupPage> : stepCard}
        </FreshVisit>
      </CardLookProvider>
    ) : (
      <main className="relative flex min-h-dvh flex-col bg-app text-fg">
        <Backdrop level={0} step={step.id} />
        <p className="relative flex items-center gap-2.5 px-5 pt-5 text-ui font-medium sm:px-8 sm:pt-7">
          <BadgerMark className="h-4 w-auto text-brand-cream" />
          Ratel
        </p>
        <div className="relative flex w-full flex-1 flex-col justify-center px-4 py-8 sm:px-8">
          <CardLookProvider look={look}>
            <FreshVisit>
              {step.edition ? (
                <div className="mx-auto w-full max-w-[1120px]">{stepCard}</div>
              ) : (
                stepCard
              )}
            </FreshVisit>
          </CardLookProvider>
        </div>
      </main>
    );
  return ConsoleAccessGate ? <ConsoleAccessGate>{page}</ConsoleAccessGate> : page;
}
