"use client";

import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { OnboardingCardControls } from "@/lib/contracts/onboarding-card";

/** Opens the help card from the card that it helps, and closes it back to that card. */
export type HelpControls = Pick<OnboardingCardControls, "openHelp" | "closeHelp">;

const HelpContext = createContext<HelpControls>({ openHelp: null, closeHelp: null });

export function useHelp(): HelpControls {
  return useContext(HelpContext);
}

/**
 * A card and the help card that opens in its place, from a link on the card. The card stays mounted
 * while the help shows, so what the person did on it is there when they come back.
 */
export function HelpPair({ card, help }: { card: ReactNode; help: ReactNode }) {
  const [open, setOpen] = useState(false);
  const forCard = useMemo<HelpControls>(
    () => ({ openHelp: () => setOpen(true), closeHelp: null }),
    [],
  );
  const forHelp = useMemo<HelpControls>(
    () => ({ openHelp: null, closeHelp: () => setOpen(false) }),
    [],
  );
  // The button that opened or closed it is hidden now: the focus goes to the card that shows.
  const root = useRef<HTMLDivElement>(null);
  const shown = useRef(open);
  useEffect(() => {
    if (shown.current === open) return;
    shown.current = open;
    root.current
      ?.querySelector<HTMLElement>(
        ":scope > :not([hidden]) [data-setup-card], :scope > [data-setup-card]",
      )
      ?.focus({ preventScroll: true });
  }, [open]);
  return (
    <div ref={root}>
      <div hidden={open}>
        <HelpContext.Provider value={forCard}>{card}</HelpContext.Provider>
      </div>
      {open ? <HelpContext.Provider value={forHelp}>{help}</HelpContext.Provider> : null}
    </div>
  );
}
