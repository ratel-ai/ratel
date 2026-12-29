import { cn } from "@ratel/design-system/cn";
import type { NeedsYouSetup } from "@/lib/views/home/needs-you";

/** After "Getting started": the place of the card in front, and one small segment for each card. */
export function SetupProgress({ progress }: { progress: NonNullable<NeedsYouSetup["progress"]> }) {
  const { index, total, states } = progress;
  return (
    <span className="flex items-center gap-3">
      <span>
        {index} of {total}
      </span>
      <span aria-hidden className="flex items-center gap-1">
        {states.map((state, at) => (
          <span
            // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list, in the plan's order.
            key={at}
            className={cn(
              "h-1 w-4 rounded-full transition-colors duration-300 motion-reduce:transition-none",
              at + 1 === index
                ? "bg-brand-cream"
                : state === "todo"
                  ? "bg-mark-track"
                  : state === "skipped"
                    ? "bg-fg-faint"
                    : "bg-success",
            )}
          />
        ))}
      </span>
    </span>
  );
}
