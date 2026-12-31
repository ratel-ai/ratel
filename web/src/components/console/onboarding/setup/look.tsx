"use client";

import { BadgerMark } from "@ratel/design-system/badger-mark";
import { type SplitCardProps, SplitCardTopic } from "@ratel/design-system/split-card";
import type { ReactNode } from "react";
import { type BadgerPose, BadgerStrip } from "@/components/console/badgers/BadgerStrip";

/**
 * How a card of Ratel's own looks (a card of the setup, the welcome card) in the look `plain`: the
 * badger is on a strip over the words. With the look `deck` it is a sheet of the deck
 * (`SetupDeckCard`), or the landscape of the welcome (`WelcomeLandscape`).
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
  card: Pick<SplitCardProps, "picture">;
  /** Over the title. */
  lead: ReactNode;
  /** The space over the title and over the text. */
  under: { title: string; text: string };
};

export function plainLook({ topic, pose, mood, close, className }: SetupArt): SetupLook {
  return {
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
  };
}
