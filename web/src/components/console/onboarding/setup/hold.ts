"use client";

import { createContext, useContext } from "react";

/**
 * Why the page keeps the setup card that it shows, whatever the next read of the setup says: its
 * action runs, a part of it failed and the card says which, or the setup is complete and the card
 * says so once. It is a state of the page only: a reload shows what comes next.
 */
export type SetupHold = "busy" | "failed" | "complete";

export const SetupHoldContext = createContext<(hold: SetupHold | null) => void>(() => {});

export const useSetupHold = () => useContext(SetupHoldContext);
