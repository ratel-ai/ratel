"use client";

import type { ReactNode } from "react";
import { useOnboardingCard } from "@/lib/contracts/onboarding-card";
import {
  QuietButton,
  SetupCardActions,
  SetupCardFrame,
  type SetupCardView,
  SkipButton,
} from "./SetupCardFrame";

/** The card of an edition's step in the browser. It always has a way on. */
export function EditionCardFrame({
  projectId,
  card,
  help,
  actions,
  evidence,
}: {
  projectId: string | null;
  card: SetupCardView;
  help: boolean;
  actions: ReactNode;
  evidence: ReactNode;
}) {
  const { words } = card;
  // With no button of its own and no "Not now", the card would hold the person: it gets one back.
  const quiet = words.quiet === null && !actions && !words.primary ? "Not now" : words.quiet;
  return (
    <SetupCardFrame
      projectId={projectId}
      card={card}
      evidence={evidence ?? undefined}
      actions={
        actions ?? (
          <SetupCardActions
            words={words}
            quiet={help ? <BackToSetup /> : <SkipButton label={quiet} />}
          />
        )
      }
    />
  );
}

function BackToSetup() {
  const { closeHelp } = useOnboardingCard();
  return <QuietButton onClick={() => closeHelp?.()}>Back to setup</QuietButton>;
}
