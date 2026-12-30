"use client";

import { createContext, useContext } from "react";

/** Where a setup card lies in the deck. */
export type SetupSeat = {
  /** 0 is the front. */
  depth: number;
  /** Brings the card to the front; absent for a card that a help card covers. */
  onShow?: () => void;
};

const SeatContext = createContext<SetupSeat>({ depth: 0 });

export const SetupSeatProvider = SeatContext.Provider;

export function useSetupSeat(): SetupSeat {
  return useContext(SeatContext);
}
