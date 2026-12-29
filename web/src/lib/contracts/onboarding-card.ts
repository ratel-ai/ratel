"use client";

import { createContext, useContext } from "react";

/**
 * What a component of an onboarding card can do with its card, for the core's own cards and for an
 * edition's (`EditionUi.OnboardingCards`): both read the same context, which the core fills.
 */
export type OnboardingCardControls = {
  /** Skip the step, as "Not now" does: the next card comes, with Undo in a toast. */
  skip(): Promise<void>;
  /** The step changed something: read the setup again. The next card comes when the step is done. */
  refresh(): void;
  /** Open the help card in the place of this one; null when this card has no help. */
  openHelp: (() => void) | null;
  /** Close the help card; null on any other card. */
  closeHelp: (() => void) | null;
  /** Say that the person used the card's action, for the product events. */
  acted(): void;
  /** A skip or a refresh is on its way. */
  busy: boolean;
};

const none = async () => {};

/** Outside a card (a preview, a test) nothing happens. */
export const OnboardingCardContext = createContext<OnboardingCardControls>({
  skip: none,
  refresh: () => {},
  openHelp: null,
  closeHelp: null,
  acted: () => {},
  busy: false,
});

export function useOnboardingCard(): OnboardingCardControls {
  return useContext(OnboardingCardContext);
}
