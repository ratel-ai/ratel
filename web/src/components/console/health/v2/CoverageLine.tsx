import { cn } from "@ratel/design-system/cn";
import { coverageRuns, type ReadingCoverage } from "@/lib/readings/trace-signals/coverage";
import { absoluteTime, timeAgo } from "@/lib/views/intents/map/labels";

/**
 * When the reading ran and how many of the window's runs it read. Drawn only when it read a
 * small part of them: a reading that covers its window needs no caveat.
 */
export function CoverageLine({
  coverage,
  now = new Date(),
  className,
}: {
  coverage: ReadingCoverage | null | undefined;
  now?: Date;
  className?: string;
}) {
  if (!coverage?.low) return null;
  const readAt = coverage.readAt ? new Date(coverage.readAt) : null;
  return (
    <p
      className={cn("text-sm text-fg-muted tabular-nums", className)}
      data-reading-coverage={`${coverage.runsRead}/${coverage.runsInWindow}`}
    >
      The last reading
      {readAt ? (
        <>
          {" "}
          (
          <time dateTime={readAt.toISOString()} title={absoluteTime(readAt)}>
            {timeAgo(readAt, now).toLowerCase()}
          </time>
          )
        </>
      ) : null}{" "}
      read {coverageRuns(coverage)}.
    </p>
  );
}
