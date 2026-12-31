"use client";

import { toast } from "@ratel/design-system/toast";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { readAgentThreadAction } from "@/app/(console)/project/[projectId]/agent/actions";
import { askOverviewAction } from "@/app/(console)/project/[projectId]/agent/overview-actions";
import type { MessageDto } from "@/lib/agents/threads/dto";
import { failureWords } from "@/lib/agents/threads/refused-ask";
import type { NeedsYouCard } from "@/lib/views/home/needs-you";

/** How often a card's next version is looked for while the agent makes it. */
const REVISE_POLL_MS = 1_500;

export type CardRevisions = {
  /** The cards whose next version the agent makes now: card id → its run's thread. */
  working: Readonly<Record<string, string>>;
  /** The next versions made on this visit. */
  replaced: readonly string[];
  /** The card to show first: the last next version, or the answer of a run that made none. */
  pinned: string | null;
  /** Ask for the card's next version with the member's reply; the error when the ask fails. */
  revise(card: NeedsYouCard, text: string): Promise<{ ok: true } | { ok: false; error: string }>;
};

/**
 * A Reply on a card asks the agent for the card's next version: a card that
 * supersedes it. The card shimmers while the run works; then its next version comes first, or,
 * when the agent could not make one, its answer card says why. A run that ends with neither says
 * so in a toast.
 */
export function useCardRevisions(
  projectId: string,
  refresh: (() => Promise<NeedsYouCard[]>) | undefined,
  /** The run of a reply ended: its thread's messages. */
  onEnd: (messages: readonly MessageDto[]) => void,
): CardRevisions {
  const [working, setWorking] = useState<Record<string, string>>({});
  const [replaced, setReplaced] = useState<string[]>([]);
  const [pinned, setPinned] = useState<string | null>(null);
  const now = useRef(working);
  now.current = working;

  const revise = useCallback<CardRevisions["revise"]>(
    async (card, text) => {
      const asked = await askOverviewAction({ projectId, text, replace: card.id }).catch(() => ({
        ok: false as const,
        error: "Could not reach the server. Try again.",
      }));
      if (!asked.ok) return { ok: false, error: asked.error };
      setWorking((map) => ({ ...map, [card.id]: asked.threadId }));
      return { ok: true };
    },
    [projectId],
  );

  const busy = Object.keys(working).length > 0;
  useEffect(() => {
    if (!busy || !refresh) return;
    const check = async () => {
      for (const [cardId, threadId] of Object.entries(now.current)) {
        const read = await readAgentThreadAction({ projectId, threadId }).catch(() => null);
        if (!read?.ok || read.thread.open) continue;
        onEnd(read.messages);
        const listed = await refresh().catch(() => [] as NeedsYouCard[]);
        const next = listed.find((card) =>
          card.links.some(
            (link) =>
              link.kind === "supersedes" && link.fromCardId === card.id && link.toCardId === cardId,
          ),
        );
        setWorking(({ [cardId]: _done, ...rest }) => rest);
        // No next version: the agent's answer, why it could not, comes first instead.
        const answer = listed.find((card) => card.threadId === threadId);
        if (next) {
          setReplaced((ids) => [...ids, next.id]);
          setPinned(next.id);
        } else if (answer) {
          setPinned(answer.id);
        } else {
          toast({
            tone: "danger",
            source: "agent",
            title: "The card did not change",
            description:
              failureWords(read.messages, read.thread.lastError) ??
              "The agent ended without an answer. Try again.",
          });
        }
      }
    };
    const timer = window.setInterval(() => void check(), REVISE_POLL_MS);
    return () => window.clearInterval(timer);
  }, [busy, projectId, refresh, onEnd]);

  // One object while nothing changes: the agent's context value depends on it.
  return useMemo(
    () => ({ working, replaced, pinned, revise }),
    [working, replaced, pinned, revise],
  );
}
