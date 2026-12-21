import { Skeleton } from "@ratel/design-system/states";

/**
 * The Scorers pages while they load. Each page draws its header outside its Suspense (the name,
 * summary and actions of a scorer in small Suspenses of their own), so these are the body alone.
 */

/** Keys for n placeholders that never move. */
function slots(count: number): string[] {
  return Array.from({ length: count }, (_, n) => `slot-${n}`);
}

/** The Scorers list under its header: the rows. */
export function ScorersListSkeleton() {
  return (
    <>
      <span role="status" className="sr-only">
        Loading scorers…
      </span>
      <div aria-hidden className="flex flex-col gap-2">
        {slots(6).map((slot) => (
          <Skeleton key={slot} className="h-14 w-full" />
        ))}
      </div>
    </>
  );
}

/** One scorer under its header: its numbers and trend, then its latest results. */
export function ScorerSkeleton() {
  return (
    <>
      <span role="status" className="sr-only">
        Loading scorer…
      </span>
      <div aria-hidden className="flex flex-col gap-4">
        <Skeleton className="h-56 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
    </>
  );
}
