"use client";

import { createContext, useCallback, useContext, useMemo, useState } from "react";

/**
 * Why the page keeps the setup card that it shows, whatever the next read of the setup says: its
 * action runs, a part of it failed and the card says which, or the setup is complete and the card
 * says so once. It is a state of the page only: a reload shows what comes next.
 */
export type SetupHold = "busy" | "failed" | "complete";

type SetupState = {
  hold: SetupHold | null;
  setHold: (hold: SetupHold | null) => void;
  /** What a card keeps while it leaves the page and comes back (another card of the pile in front). */
  kept: Readonly<Record<string, unknown>>;
  keep: (key: string, value: unknown) => void;
};

const NONE: SetupState = { hold: null, setHold: () => {}, kept: {}, keep: () => {} };

export const SetupStateContext = createContext<SetupState>(NONE);

/** The state of the setup on one page: the panel has it, so no card that unmounts loses it. */
export function useSetupState(): SetupState {
  const [hold, setHold] = useState<SetupHold | null>(null);
  const [kept, setKept] = useState<SetupState["kept"]>({});
  const keep = useCallback(
    (key: string, value: unknown) => setKept((now) => ({ ...now, [key]: value })),
    [],
  );
  return useMemo(() => ({ hold, setHold, kept, keep }), [hold, kept, keep]);
}

export function useSetupHold(): Pick<SetupState, "hold" | "setHold"> {
  return useContext(SetupStateContext);
}

/** `useState` whose value the panel keeps, by a key of the card. */
export function useKept<T>(key: string, initial: T): [T, (value: T) => void] {
  const { kept, keep } = useContext(SetupStateContext);
  const set = useCallback((value: T) => keep(key, value), [keep, key]);
  return [Object.hasOwn(kept, key) ? (kept[key] as T) : initial, set];
}
