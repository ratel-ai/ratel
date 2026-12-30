"use client";

import type { Paper } from "@ratel/design-system/paper";
import { createContext, type ReactNode, useContext } from "react";
import type { CardLook } from "@/lib/contracts/card-look";
import { type CardPaperInput, cardPaper } from "@/lib/views/home/card-paper";

const CardLookContext = createContext<CardLook>("plain");

/**
 * The look of the cards under it, as the server read it (`lib/views/home/card-look-gate.ts`).
 * Without a look it keeps the one around it, which is `plain` at the root.
 */
export function CardLookProvider({
  look,
  children,
}: {
  look: CardLook | undefined;
  children: ReactNode;
}) {
  const around = useContext(CardLookContext);
  return <CardLookContext.Provider value={look ?? around}>{children}</CardLookContext.Provider>;
}

/** The look that a card draws itself in. */
export function useCardLook(): CardLook {
  return useContext(CardLookContext);
}

/** Gives the paper of a card; undefined in the `plain` look, where no card has one. */
export function usePaperOf(): (card: CardPaperInput) => Paper | undefined {
  return useCardLook() === "deck" ? cardPaper : NO_PAPER;
}

const NO_PAPER = () => undefined;
