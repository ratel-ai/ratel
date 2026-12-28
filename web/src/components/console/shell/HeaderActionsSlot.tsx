"use client";

import {
  createContext,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
  useContext,
  useLayoutEffect,
  useState,
} from "react";
import { createPortal } from "react-dom";

/**
 * Header actions that live in the page's body. A page draws its header outside its Suspense, but
 * some actions are controls of the body's own state (Explore's Add panel works on the panels the
 * body holds): the header keeps a slot with the actions' placeholder, and the body renders its
 * actions into it once it has loaded (`HeaderActions`, a portal, so they keep the body's state).
 */

type Slot = {
  target: HTMLElement | null;
  setTarget: (element: HTMLElement | null) => void;
  setFilled: Dispatch<SetStateAction<number>>;
  filled: boolean;
};

const SlotContext = createContext<Slot | null>(null);

/** Around a page's header and body: where the body's `HeaderActions` land. */
export function HeaderActionsProvider({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  const [filled, setFilled] = useState(0);
  return (
    <SlotContext value={{ target, setTarget, setFilled, filled: filled > 0 }}>
      {children}
    </SlotContext>
  );
}

/** In the header's actions: the placeholder until the body's actions are in, then them. */
export function HeaderActionsSlot({ fallback }: { fallback: ReactNode }) {
  const slot = useContext(SlotContext);
  return (
    <>
      {slot?.filled ? null : fallback}
      <div ref={slot?.setTarget} className="contents" />
    </>
  );
}

/** The body's header actions, drawn in the header's slot; in place without one (a test). */
export function HeaderActions({ children }: { children: ReactNode }) {
  const slot = useContext(SlotContext);
  const setFilled = slot?.setFilled;
  useLayoutEffect(() => {
    if (!setFilled) return;
    setFilled((count) => count + 1);
    return () => setFilled((count) => count - 1);
  }, [setFilled]);
  if (!slot) return children;
  return slot.target ? createPortal(children, slot.target) : null;
}
