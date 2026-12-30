"use client";

import { BadgerMark } from "@ratel/design-system/badger-mark";
import { type SplitCardProps, SplitCardTopic } from "@ratel/design-system/split-card";
import type { ReactNode } from "react";
import { useCardLook } from "@/components/console/agent/CardLook";
import { BadgerScene } from "@/components/console/badgers/BadgerScene";
import { type BadgerPose, BadgerStrip } from "@/components/console/badgers/BadgerStrip";
import type { CardLook } from "@/lib/contracts/card-look";
import { PICTOGRAMS, setupPaper } from "@/lib/views/home/card-paper";

/**
 * How a card of Ratel's own looks (a card of the setup, the welcome card), in each look: `deck` has
 * the badger on the paper of the hour under the first line, `plain` has it on a strip over the words.
 */
type SetupArt = {
  topic: readonly string[];
  pose?: BadgerPose | null;
  mood?: "night" | "sunrise";
  /** The way out at the end of the first line; it takes the class of that line. */
  close?: (className: string) => ReactNode;
  /** The height of the art. */
  className?: string;
};

type SetupLook = {
  /** What `SplitCard` gets. */
  card: Pick<SplitCardProps, "paper" | "head" | "picture">;
  /** Over the title. */
  lead: ReactNode;
  /** The space over the title and over the text. */
  under: { title?: string; text: string };
};

const LOOKS: Record<CardLook, (art: SetupArt) => SetupLook> = {
  deck: ({ topic, pose, mood = "night", close, className }) => ({
    card: {
      paper: setupPaper(mood),
      head: (
        <div className="flex h-7 min-w-0 items-center gap-3">
          <SplitCardTopic words={topic} pictogram={PICTOGRAMS.paw} />
          {close?.("")}
        </div>
      ),
      picture: <BadgerScene pose={pose ?? undefined} mood={mood} className={className} />,
    },
    lead: null,
    under: { text: "mt-2.5" },
  }),
  plain: ({ topic, pose, mood, close, className }) => ({
    card: {
      picture: (
        <BadgerStrip pose={pose ?? undefined} mood={mood} className={className}>
          <div className="flex h-14 items-center gap-2 px-5 @min-[440px]/split:px-7">
            <BadgerMark className="h-3 w-auto shrink-0 text-art-cream" />
            <span className="text-ui font-medium text-art-cream">Ratel agent</span>
            {close?.("text-art-cream hover:bg-art-cream/15 hover:text-art-cream")}
          </div>
        </BadgerStrip>
      ),
    },
    lead: <SplitCardTopic words={topic} dot="bg-success" />,
    under: { title: "mt-2", text: "mt-3" },
  }),
};

export function useSetupLook(art: SetupArt): SetupLook {
  return LOOKS[useCardLook()](art);
}
