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

/**
 * The card of an edition's step in the browser. It always has a way on: a help card closes back to
 * the setup from its corner, whatever its own buttons are.
 */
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
  const quiet = words.quiet === null && !words.primary && !help ? "Not now" : words.quiet;
  return (
    <SetupCardFrame
      projectId={projectId}
      card={card}
      closable={help}
      controls={false}
      evidence={evidence ?? undefined}
      actions={
        actions ?? (
          <SetupCardActions
            words={words}
            quiet={help && !quiet ? <BackToSetup /> : <SkipButton label={quiet} />}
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
