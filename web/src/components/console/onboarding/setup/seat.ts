"use client";

import { createContext, useContext } from "react";

/** Where a setup card lies in the deck. */
export type SetupSeat = {
  /** 0 is the front. */
  depth: number;
  /** The deck changed since the page came: what stands beside the card comes up with it. */
  moved?: boolean;
  /** A help card comes from the side and lands on the card that it helps. */
  drops?: boolean;
  /** Brings the card to the front; absent for a card that a help card covers. */
  onShow?: () => void;
  /** It lies further back than the pile shows. */
  under?: boolean;
  /** In the spread: the card with the focus stands up. */
  onHold?: () => void;
  /** Tells the deck that the card has a new element, such as when its data comes. */
  onDraw?: () => void;
  /** Tells the deck that a help card lies on the card, or that it is gone. */
  onCover?: (covered: boolean) => void;
};

const SeatContext = createContext<SetupSeat>({ depth: 0 });

export const SetupSeatProvider = SeatContext.Provider;

export function useSetupSeat(): SetupSeat {
  return useContext(SeatContext);
}
