import { cn } from "@ratel/design-system/cn";
import { Skeleton } from "@ratel/design-system/states";

/**
 * Agent health while it loads (DESIGN.md, Loading). The page draws its header itself, outside its
 * Suspense, so these draw only the body, in the page's own order: the score card and the four
 * categories, so nothing moves when the data lands. Each part is also the fallback of the section
 * that waits on its own read, at the height of what it stands for.
 */
export function SummarySkeleton() {
  return (
    <div className="flex flex-col gap-8" data-summary-skeleton="">
      <span role="status" className="sr-only">
        Loading Agent health…
      </span>
      <ScoreCardSkeleton />
      <IssuesSkeleton />
    </div>
  );
}

/** The score card: the ring, the headline, its line and the fix button. */
export function ScoreCardSkeleton({ strip = false }: { strip?: boolean }) {
  return (
    <div
      aria-hidden
      className={cn(
        "grid gap-x-8 gap-y-5 rounded-lg border border-line bg-raised p-5 shadow-card sm:p-6",
        strip && "xl:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]",
      )}
      data-score-skeleton=""
    >
      <div className="flex items-center gap-5 sm:gap-7">
        <Skeleton className="size-32 shrink-0 rounded-full" />
        <div className="flex flex-1 flex-col gap-3">
          <Skeleton className="h-6 w-56 max-w-full" />
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-8 w-32" />
        </div>
      </div>
      {strip ? (
        // The column beside the score (`FocusedScore`): a rule on its left, or above it.
        <div className="flex min-w-0 flex-col justify-center border-line max-xl:border-t max-xl:pt-5 xl:border-l xl:pl-8">
          <TaskStripSkeleton />
        </div>
      ) : null}
    </div>
  );
}

/** What the tasks came to, beside the score or in its own card: the count, the bar, four rows. */
export function TaskStripSkeleton() {
  return (
    <div aria-hidden className="flex min-w-0 flex-col" data-task-strip-skeleton="">
      <div className="flex h-7 items-center justify-between gap-3">
        <Skeleton className="h-3 w-32" />
        <Skeleton className="h-3 w-24" />
      </div>
      <Skeleton className="mt-1 mb-2 h-1.5 w-full rounded-full" />
      {Array.from({ length: 4 }, (_, index) => (
        <div key={index} className="flex h-8 items-center gap-2">
          <Skeleton className="size-2" />
          <Skeleton className="h-3 w-28" />
          <Skeleton className="ml-auto h-3 w-12" />
        </div>
      ))}
    </div>
  );
}

/** The issues: the section's title, its line and the four categories. */
export function IssuesSkeleton() {
  return (
    <div aria-hidden className="flex flex-col gap-3" data-issues-skeleton="">
      <Skeleton className="h-4 w-24" />
      <Skeleton className="h-3 w-64" />
      <div className="divide-y divide-line rounded-lg border border-line">
        {Array.from({ length: 4 }, (_, index) => (
          <div key={index} className="flex h-12 items-center gap-2.5 px-4">
            <Skeleton className="size-3.5" />
            <Skeleton className="h-4 w-48" />
            <Skeleton className="ml-auto h-3 w-20" />
          </div>
        ))}
      </div>
    </div>
  );
}

/** The header's actions while the reading loads: the window switch and the menu. */
export function SummaryActionsSkeleton() {
  return (
    <>
      <Skeleton className="h-8 w-36" />
      <Skeleton className="size-8" />
    </>
  );
}
