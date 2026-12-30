"use client";

import dynamic from "next/dynamic";
import { cardEvidence, type EvidencePlan } from "@/lib/views/home/card-evidence";
import type { NeedsYouCard } from "@/lib/views/home/needs-you";
import { type EvidenceRead, useCardEvidence } from "./reader";

/**
 * The right half of a card of the agent: the first thing of `cardEvidence`, a line for what Accept
 * does, and Details, which puts all that the card holds in the body's place. What is read from the
 * project comes after the message: a skeleton of the same height holds its place, and a read that
 * fails leaves what the card says itself.
 */

export type CardEvidenceView = {
  plan: EvidencePlan;
  /** The evidence needs the project's data, and this surface has no reader of it. */
  elsewhere?: boolean;
  read: EvidenceRead | null;
  reader: ReturnType<typeof useCardEvidence>;
  /** The read failed: what shows in its place keeps the height of its skeleton. */
  held?: boolean;
};

/** What a card shows beside its message; null for a card with only text. */
export function useEvidenceView(
  card: NeedsYouCard,
  {
    wanted,
    preview,
  }: {
    /** The card is in front, or next: one further back reads nothing yet. */
    wanted: boolean;
    /** A card that is not made yet: it never reads. */
    preview: boolean;
  },
): CardEvidenceView | null {
  const first = cardEvidence(card);
  const reads = first?.reads ?? false;
  const found = useCardEvidence(card.id, card.updatedAt, wanted && reads && !preview);
  const reader = preview ? null : found;
  if (!first) return null;
  if (!reads) return { plan: first, read: null, reader: null };
  // No reader here, or nothing came back: the card's own words.
  const failed = reader === null || reader.read.state === "failed";
  // A fix whose text could not be read still has its figures on the card.
  if (failed && !(first.body.kind === "fix" && card.fix)) {
    const plan = cardEvidence(card, { read: "failed" });
    return plan
      ? { plan, read: null, reader: null, elsewhere: reader === null, held: reader !== null }
      : null;
  }
  return { plan: first, read: reader?.read ?? { state: "failed" }, reader };
}

export type CardEvidenceProps = {
  /** The id of the details, for the button that opens them. */
  id: string;
  projectId: string;
  card: NeedsYouCard;
  view: CardEvidenceView;
  details: boolean;
  onDetails: (open: boolean) => void;
  /** A card that is not made yet: nothing links anywhere. */
  preview?: boolean;
  /** The agent makes the card's next version: this evidence is about to change. */
  updating?: boolean;
  /** The message does not fit its lines: the details have all of it. */
  cut?: boolean;
  /** The title does not fit its lines. */
  titleCut?: boolean;
};

/** A chunk of its own: the drawings are not in the code of the card. */
export const CardEvidence = dynamic(
  () => import("./deck/DeckEvidence").then((all) => all.DeckEvidence),
  {
    loading: () => <div className="h-full min-h-66" aria-busy="true" />,
  },
);
