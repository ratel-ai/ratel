"use client";

import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useCardLook } from "@/components/console/agent/CardLook";
import { takesFocus } from "@/lib/console/onboarding/help-focus";
import type { OnboardingCardControls } from "@/lib/contracts/onboarding-card";
import { useKept } from "./hold";
import { SetupSeatProvider, useSetupSeat } from "./seat";

/** Opens the help card from the card that it helps, and closes it back to that card. */
export type HelpControls = Pick<OnboardingCardControls, "openHelp" | "closeHelp">;

const HelpContext = createContext<HelpControls>({ openHelp: null, closeHelp: null });

export function useHelp(): HelpControls {
  return useContext(HelpContext);
}

const HELP_SEAT = { depth: 0, drops: true };

/** How many times the person took the skip of this help card back: each time it gets the focus. */
export const useHelpUndone = (step: string) => useKept(`help.undone.${step}`, 0);

/**
 * A card and the help card that opens in its place, from a link on the card. The card stays mounted
 * while the help shows, so what the person did on it is there when they come back. In the deck the
 * panel keeps that the help is open: after a skip and its Undo it is there as it was.
 */
export function HelpPair({
  step,
  card,
  help,
}: {
  /** The step of the help card. */
  step: string;
  card: ReactNode;
  help: ReactNode;
}) {
  const inDeck = useCardLook() === "deck";
  const ownOpen = useState(false);
  const keptOpen = useKept(`help.open.${step}`, false);
  const [open, setOpen] = inDeck ? keptOpen : ownOpen;
  const forCard = useMemo<HelpControls>(
    () => ({ openHelp: () => setOpen(true), closeHelp: null }),
    [setOpen],
  );
  const forHelp = useMemo<HelpControls>(
    () => ({ openHelp: null, closeHelp: () => setOpen(false) }),
    [setOpen],
  );
  // The button that opened or closed it is hidden now: the focus goes to the card that shows.
  const root = useRef<HTMLDivElement>(null);
  const shown = useRef(open);
  // "Undo" is on a message that is gone too.
  const [undone] = useHelpUndone(step);
  const answered = useRef(0);
  useEffect(() => {
    const active = document.activeElement;
    const takes = takesFocus({
      open,
      wasOpen: shown.current,
      undone: inDeck ? undone : 0,
      answered: answered.current,
      isFree: !active || active === document.body,
    });
    shown.current = open;
    answered.current = inDeck ? undone : 0;
    if (!takes) return;
    const shows = root.current
      ? root.current.querySelector<HTMLElement>(
          ":scope > :not([hidden]) [data-setup-card], :scope > [data-setup-card]",
        )
      : document.querySelector<HTMLElement>("[data-front] [data-setup-card]");
    shows?.focus({ preventScroll: true });
  }, [open, undone, inDeck]);
  const seat = useSetupSeat();
  const { onCover } = seat;
  useLayoutEffect(() => {
    if (!open || !onCover) return;
    onCover(true);
    return () => onCover(false);
  }, [open, onCover]);
  // It was opened one time: from then on what stands beside the cards comes up.
  const [moved, setMoved] = useState(false);
  if (open && !moved) setMoved(true);
  // In the deck the help card lies on the card that it helps, and both are cards of the table.
  if (useCardLook() === "deck") {
    return (
      <>
        <SetupSeatProvider value={{ ...seat, depth: open ? 1 : 0, moved: moved || seat.moved }}>
          <HelpContext.Provider value={forCard}>{card}</HelpContext.Provider>
        </SetupSeatProvider>
        {open ? (
          <SetupSeatProvider value={HELP_SEAT}>
            <HelpContext.Provider value={forHelp}>{help}</HelpContext.Provider>
          </SetupSeatProvider>
        ) : null}
      </>
    );
  }
  return (
    <div ref={root}>
      <div hidden={open}>
        <HelpContext.Provider value={forCard}>{card}</HelpContext.Provider>
      </div>
      {open ? <HelpContext.Provider value={forHelp}>{help}</HelpContext.Provider> : null}
    </div>
  );
}
