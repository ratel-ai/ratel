import { cn } from "@ratel/design-system/cn";
import type { ReactNode } from "react";

/**
 * A flat evergreen strip with a disc in it, and one badger that stands on its lower edge: the art of
 * "All quiet" and, in the `plain` look, of the setup cards (DESIGN.md, Illustrations; in the deck a
 * setup card has `SetupLandscape`). Cream at night, before the first
 * run; coral at sunrise, once it arrived. The ground is the same in both themes. All of it is
 * decoration: no part of it is read aloud, and no card of the agent has it.
 */

export type BadgerPose =
  | "waving"
  | "searching"
  | "tangled"
  | "celebration"
  | "construction"
  | "sleeping";

/** `public/badgers/<pose>-small.webp`: trimmed to the badger, under 60 KB each. */
export const POSE_SIZE: Record<BadgerPose, { width: number; height: number }> = {
  waving: { width: 255, height: 400 },
  searching: { width: 360, height: 285 },
  tangled: { width: 360, height: 254 },
  celebration: { width: 262, height: 400 },
  construction: { width: 250, height: 400 },
  sleeping: { width: 327, height: 340 },
};

export function BadgerStrip({
  pose,
  mood = "night",
  className,
  children,
}: {
  /** Absent: the strip and its disc alone. */
  pose?: BadgerPose;
  mood?: "night" | "sunrise";
  /** Its size: a height for a strip over a message, or a width and a height for a tile. */
  className?: string;
  /** Over the ground, such as the line that names the agent. */
  children?: ReactNode;
}) {
  return (
    <div
      className={cn("relative h-32 overflow-clip bg-art-ground", className)}
      data-badger-strip={mood}
    >
      <span
        aria-hidden
        className={cn(
          "absolute top-[16%] right-[14%] aspect-square h-[44%] rounded-full transition-colors duration-500 motion-reduce:transition-none",
          mood === "sunrise" ? "bg-art-coral" : "bg-art-cream",
        )}
      />
      {pose ? (
        // biome-ignore lint/performance/noImgElement: small, already sized, and decoration.
        <img
          src={`/badgers/${pose}-small.webp`}
          alt=""
          {...POSE_SIZE[pose]}
          decoding="async"
          className={cn(
            "pointer-events-none absolute bottom-0 h-[82%] w-auto select-none @max-[440px]/split:h-[62%]",
            // Clear of the line that names the agent.
            children ? "left-[37%]" : "left-[12%]",
          )}
        />
      ) : null}
      {children ? <div className="relative">{children}</div> : null}
    </div>
  );
}
