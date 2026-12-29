"use client";

import dynamic from "next/dynamic";
import {
  type ComponentType,
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import type { CardEvidenceData } from "@/lib/views/home/card-evidence";

/**
 * How a card gets the evidence that is read from the project (`cardEvidence`, `reads`), after its
 * message shows. The console's pages have a reader; a surface with none (an MCP App view, the
 * preview of a card that is not made yet) makes no call, and its cards show what they say
 * themselves. The drawings load with the first evidence, not with the card.
 */

export type EvidenceRead =
  | { state: "reading" }
  | { state: "read"; data: CardEvidenceData }
  /** Not there, or not readable now. */
  | { state: "failed" };

type EvidenceBodyProps = { projectId: string; data: CardEvidenceData };

type Reader = {
  read(cardId: string, version: string): Promise<CardEvidenceData | null>;
  /** What an earlier read of the same version gave; undefined when none ended. */
  known(cardId: string, version: string): CardEvidenceData | null | undefined;
  Body: ComponentType<EvidenceBodyProps>;
  Preview: ComponentType<Pick<EvidenceBodyProps, "data">>;
};

const Context = createContext<Reader | null>(null);

/** How long a card's evidence serves the page, its pile and the floating agent, before a new read. */
const FRESH_MS = 60_000;

const Body = dynamic(() => import("./bodies").then((module) => module.EvidenceBody), {
  loading: () => null,
});
const Preview = dynamic(() => import("./bodies").then((module) => module.EvidencePreview), {
  loading: () => null,
});

export function CardEvidenceProvider({
  projectId,
  children,
}: {
  projectId: string;
  children: ReactNode;
}) {
  const reader = useMemo(() => createReader(projectId), [projectId]);
  return <Context.Provider value={reader}>{children}</Context.Provider>;
}

/**
 * The evidence of one card. `wanted` is false for a card that does not show its evidence yet (one
 * further back in a pile): it reads nothing. Null when this surface has no reader.
 */
export function useCardEvidence(
  cardId: string,
  version: string,
  wanted: boolean,
): { read: EvidenceRead; reader: Pick<Reader, "Body" | "Preview"> } | null {
  const reader = useContext(Context);
  const key = `${cardId}:${version}`;
  const [ended, setEnded] = useState<{ key: string; data: CardEvidenceData | null } | null>(null);
  useEffect(() => {
    if (!reader || !wanted) return;
    let stale = false;
    void reader.read(cardId, version).then((data) => {
      if (!stale) setEnded({ key: `${cardId}:${version}`, data });
    });
    return () => {
      stale = true;
    };
  }, [reader, wanted, cardId, version]);
  if (!reader) return null;
  const data = ended?.key === key ? ended.data : reader.known(cardId, version);
  return {
    reader,
    read:
      data === undefined
        ? { state: "reading" }
        : data === null
          ? { state: "failed" }
          : { state: "read", data },
  };
}

function createReader(projectId: string): Reader {
  const reads = new Map<
    string,
    { at: number; answer: Promise<CardEvidenceData | null>; data?: CardEvidenceData | null }
  >();
  return {
    Body,
    Preview,
    known: (cardId, version) => reads.get(`${cardId}:${version}`)?.data,
    read(cardId, version) {
      const key = `${cardId}:${version}`;
      const kept = reads.get(key);
      if (kept && Date.now() - kept.at < FRESH_MS) return kept.answer;
      const entry: NonNullable<ReturnType<typeof reads.get>> = {
        at: Date.now(),
        answer: fetchEvidence(projectId, cardId),
        // The last figures stay while the new ones are read.
        ...(kept?.data !== undefined ? { data: kept.data } : {}),
      };
      reads.set(key, entry);
      void entry.answer.then((data) => {
        entry.data = data;
        // A failure is not kept: the next time the card shows, it asks again.
        if (data === null) entry.at = 0;
      });
      return entry.answer;
    },
  };
}

async function fetchEvidence(projectId: string, cardId: string): Promise<CardEvidenceData | null> {
  try {
    const response = await fetch(
      `/api/projects/${encodeURIComponent(projectId)}/agent/cards/${encodeURIComponent(cardId)}/evidence`,
      { headers: { accept: "application/json" }, cache: "no-store" },
    );
    const body = (await response.json()) as { ok?: boolean; evidence?: CardEvidenceData | null };
    return body.ok ? (body.evidence ?? null) : null;
  } catch {
    return null;
  }
}
