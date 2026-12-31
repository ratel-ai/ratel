"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { readStoredFlag, writeStoredFlag } from "@/components/console/health/use-stored-flag";
import { type HintSubject, hintPrompt } from "@/lib/views/agent-widget/hint-prompts";
import {
  arrivedCard,
  type Clock,
  clockLeft,
  HINT_DELAY_MS,
  HINT_MS,
  type HintKind,
  type HintView,
  hintAllowed,
  hintOnce,
  hintSeenKey,
  hintWords,
  pauseClock,
  resumeClock,
  startClock,
  TOAST_MS,
  toastHeading,
} from "@/lib/views/agent-widget/notes";
import type { NeedsYouCard } from "@/lib/views/home/needs-you";
import { usePaperOf } from "./CardLook";
import { type HintOffer, useAgentHintOffers } from "./PageContext";

/** Where an open from the edge starts, and the text the box opens with. */
export type EdgeOpening = { origin: DOMRect | null; draft: string };

/**
 * The notes over the edge of the tucked-away widget (`notes.ts`): the card toast for the newest
 * card that lands, and the page's context hint, once per kind of page. Opening from the edge
 * (`open`) takes what the note shows: the toast's card in front, or the hint's prompt in the box.
 */
export function useEdgeNotes({
  tucked,
  open,
  waiting,
  loaded,
  firstHide,
  modKey,
  pathname,
  onFront,
  say,
}: {
  tucked: boolean;
  /** The widget is open. */
  open: boolean;
  waiting: readonly NeedsYouCard[];
  loaded: boolean;
  /** The first-hide hint shows. */
  firstHide: boolean;
  modKey: string | null;
  pathname: string;
  /** Bring a card to the front of the pile. */
  onFront: (cardId: string) => void;
  /** Tell a screen reader. */
  say: (text: string) => void;
}) {
  const paperOf = usePaperOf();
  const toastRef = useRef<HTMLButtonElement>(null);
  const toast = useCardToast({ tucked, waiting, loaded, modKey, say });

  // The hint the page offered, on its path, until it shows or the page changes.
  const [offer, setOffer] = useState<HintOffer | null>(null);
  // The hint that shows, with its subject for the prompt.
  const [shown, setShown] = useState<{ kind: HintKind; subject?: HintSubject } | null>(null);
  const hint = shown?.kind ?? null;
  // The hints of this page view (`hintAllowed`): a new path is a new view.
  const view = useRef<HintView & { path: string }>({ path: pathname, shown: [], dismissed: false });
  useAgentHintOffers(setOffer);
  useEffect(() => {
    setOffer((current) => (current && current.path !== pathname ? null : current));
    setShown(null);
    view.current = { path: pathname, shown: [], dismissed: false };
  }, [pathname]);
  const gate = {
    tucked,
    open,
    cards: waiting.length,
    toast: toast.cardId !== null,
    firstHide,
  };
  const gateNow = useRef(gate);
  gateNow.current = gate;
  useEffect(() => {
    if (!offer || offer.path !== pathname) return;
    const timer = window.setTimeout(() => {
      setOffer(null);
      const once = hintOnce(offer.kind);
      const seen = once && readStoredFlag(hintSeenKey(offer.kind));
      if (!hintAllowed(offer.kind, { ...gateNow.current, seen, view: view.current })) return;
      if (once) writeStoredFlag(hintSeenKey(offer.kind), true);
      view.current = { ...view.current, shown: [...view.current.shown, offer.kind] };
      // A new hint takes the place of one that still shows.
      setShown({ kind: offer.kind, subject: offer.subject });
      const words = hintWords(offer.kind, modKey);
      say([words.before, words.key, words.after].filter(Boolean).join(" "));
    }, HINT_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [offer, pathname, modKey, say]);
  // It goes after a while (from when it showed), and at once when a card, the toast or the widget
  // comes.
  const hintGoes = !tucked || open || waiting.length > 0 || toast.cardId !== null;
  useEffect(() => {
    if (!hint) return;
    if (hintGoes) {
      setShown(null);
      return;
    }
    const timer = window.setTimeout(() => setShown(null), HINT_MS);
    return () => window.clearTimeout(timer);
  }, [hint, hintGoes]);

  const { cardId, close } = toast;
  /** Opening from the edge: what the note in view gives the box. The notes go. */
  const opening = useCallback((): EdgeOpening => {
    const from = cardId ? (toastRef.current?.getBoundingClientRect() ?? null) : null;
    if (cardId) onFront(cardId);
    const draft = shown && !cardId ? hintPrompt(shown.kind, shown.subject) : "";
    close();
    setShown(null);
    return { origin: from, draft };
  }, [cardId, shown, onFront, close]);

  const card = waiting.find((item) => item.id === cardId) ?? null;
  return {
    toast: {
      ref: toastRef,
      title: card?.title ?? null,
      paper: card ? paperOf(card) : undefined,
      heading: toastHeading(waiting.length),
      hold: toast.hold,
      release: toast.release,
    },
    hint: hint ? hintWords(hint, modKey) : null,
    // x: no more of Explore's hints on this page view.
    dismissHint: () => {
      view.current = { ...view.current, dismissed: true };
      setShown(null);
    },
    noted: card !== null || hint !== null,
    opening,
  };
}

/**
 * The toast for the newest card that lands while the widget is tucked away (`arrivedCard`): it
 * goes after `TOAST_MS`, and its time stops while the pointer or the focus is on it.
 */
function useCardToast({
  tucked,
  waiting,
  loaded,
  modKey,
  say,
}: {
  tucked: boolean;
  waiting: readonly NeedsYouCard[];
  loaded: boolean;
  modKey: string | null;
  say: (text: string) => void;
}) {
  const [cardId, setCardId] = useState<string | null>(null);
  const [clock, setClock] = useState<Clock | null>(null);
  const ids = waiting.map((card) => card.id);
  const key = ids.join(" ");
  const before = useRef({ ids, tucked, loaded });
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for the ids.
  useEffect(() => {
    const now = { ids, tucked, loaded };
    const arrived = arrivedCard(before.current, now);
    before.current = now;
    if (!arrived) return;
    // The newest only: a toast that shows gives way to it.
    setCardId(arrived);
    setClock(startClock(TOAST_MS, performance.now()));
    const title = waiting.find((card) => card.id === arrived)?.title ?? "";
    say(`${toastHeading(waiting.length)}: ${title}. Press ${modKey ?? "⌘"}E to open it.`);
  }, [key, tucked, loaded]);

  // The toast goes when its time is up, when its card goes, or when the widget shows.
  const gone = cardId !== null && (!tucked || !ids.includes(cardId));
  const close = useCallback(() => {
    setCardId(null);
    setClock(null);
  }, []);
  useEffect(() => {
    if (gone) close();
  }, [gone, close]);
  useEffect(() => {
    if (!clock || clock.since === null) return;
    const timer = window.setTimeout(close, clockLeft(clock, performance.now()));
    return () => window.clearTimeout(timer);
  }, [clock, close]);

  return {
    cardId,
    close,
    hold: () => setClock((current) => current && pauseClock(current, performance.now())),
    release: () => setClock((current) => current && resumeClock(current, performance.now())),
  };
}
