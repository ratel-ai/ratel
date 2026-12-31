"use client";

import { createContext, type ReactNode, useCallback, useContext, useState } from "react";

/**
 * What a person points at in a card: a case of its test (its place in the `cells` of the fix), or a
 * time (the place of its bucket in the chart's result). The evidence says it, and the picture of the
 * same card can show it: the two are one thing. Without a provider nothing listens.
 */
export type CardPointer = { case: number } | { time: number } | null;

const PointerContext = createContext<CardPointer>(null);
const PointContext = createContext<(pointer: CardPointer) => void>(() => {});

export function CardPointerProvider({ children }: { children: ReactNode }) {
  const [pointer, setPointer] = useState<CardPointer>(null);
  const point = useCallback(
    (next: CardPointer) => setPointer((now) => (same(now, next) ? now : next)),
    [],
  );
  return (
    <PointContext.Provider value={point}>
      <PointerContext.Provider value={pointer}>{children}</PointerContext.Provider>
    </PointContext.Provider>
  );
}

/** What the person points at now. */
export function useCardPointer(): CardPointer {
  return useContext(PointerContext);
}

/** Says what the person points at. It never draws its caller again. */
export function usePointAt(): (pointer: CardPointer) => void {
  return useContext(PointContext);
}

function same(a: CardPointer, b: CardPointer): boolean {
  if (a === null || b === null) return a === b;
  if ("case" in a) return "case" in b && a.case === b.case;
  return "time" in b && a.time === b.time;
}
