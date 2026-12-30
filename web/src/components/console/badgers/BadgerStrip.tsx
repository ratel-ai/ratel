import { cn } from "@ratel/design-system/cn";

/**
 * A flat evergreen strip with a disc in it, and one badger that stands on its lower edge: the art of
 * "All quiet" (DESIGN.md, Illustrations; a setup card has `BadgerScene`). The ground is the same in both themes. All of it is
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
  className,
}: {
  /** Absent: the strip and its disc alone. */
  pose?: BadgerPose;
  /** Its size: a height for a strip over a message, or a width and a height for a tile. */
  className?: string;
}) {
  return (
    <div
      className={cn("relative h-32 overflow-clip bg-art-ground", className)}
      data-badger-strip=""
    >
      <span
        aria-hidden
        className="absolute top-[16%] right-[14%] aspect-square h-[44%] rounded-full bg-art-cream"
      />
      {pose ? (
        // biome-ignore lint/performance/noImgElement: small, already sized, and decoration.
        <img
          src={`/badgers/${pose}-small.webp`}
          alt=""
          {...POSE_SIZE[pose]}
          decoding="async"
          className="pointer-events-none absolute bottom-0 left-[12%] h-[82%] w-auto select-none"
        />
      ) : null}
    </div>
  );
}
