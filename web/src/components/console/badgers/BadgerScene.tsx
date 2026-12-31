import { cn } from "@ratel/design-system/cn";
import { type BadgerPose, POSE_SIZE } from "./BadgerStrip";

/**
 * One badger on a thin ground line with a disc behind it, on the paper of a setup card (DESIGN.md,
 * Illustrations): a cream moon before the first run, a coral sun after it. Decoration: no part of
 * it is read aloud, and no card of the agent has it.
 */
export function BadgerScene({
  pose,
  mood = "night",
  className,
}: {
  /** Absent: the disc and the ground alone. */
  pose?: BadgerPose;
  mood?: "night" | "sunrise";
  /** Its height. */
  className?: string;
}) {
  return (
    <div
      aria-hidden
      className={cn(
        "relative mx-5 h-35 overflow-clip border-b border-line-strong @min-[440px]/split:mx-7",
        className,
      )}
      data-badger-scene={mood}
    >
      <span
        className={cn(
          "absolute top-[5%] left-[62%] aspect-square h-[80%] -translate-x-1/2 rounded-full transition-colors duration-500 motion-reduce:transition-none",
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
            "pointer-events-none absolute bottom-0 h-[97%] w-auto max-w-none -translate-x-1/2 select-none",
            PLACE[pose],
          )}
        />
      ) : null}
    </div>
  );
}

/** Where each badger stands, so that its head is before the disc. */
const PLACE: Record<BadgerPose, string> = {
  waving: "left-[60%]",
  searching: "left-[52%]",
  tangled: "left-[54%]",
  celebration: "left-[62%]",
  construction: "left-[60%]",
  sleeping: "left-[56%]",
};
