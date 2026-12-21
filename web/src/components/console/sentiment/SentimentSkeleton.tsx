import { PageBody } from "@ratel/design-system/page-header";
import { Skeleton } from "@ratel/design-system/states";

/**
 * The page's body while it loads, under the header the page draws: the four numbers, the task
 * statuses, the daily chart and the reasons table.
 */
export function SentimentSkeleton() {
  return (
    <PageBody wide>
      <span role="status" className="sr-only">
        Loading sentiment…
      </span>
      <div aria-hidden className="flex flex-col gap-8">
        <Skeleton className="h-28 w-full" />
        <div className="flex flex-col gap-3">
          <Skeleton className="h-4 w-56" />
          <Skeleton className="h-2 w-full" />
          {Array.from({ length: 5 }, (_, i) => (
            <Skeleton key={i} className="h-8 w-full" />
          ))}
        </div>
        <div className="flex flex-col gap-3">
          <Skeleton className="h-4 w-28" />
          <Skeleton className="h-[13rem] w-full" />
        </div>
        <div className="flex flex-col gap-3">
          <Skeleton className="h-4 w-52" />
          {Array.from({ length: 8 }, (_, i) => (
            <Skeleton key={i} className="h-9 w-full" />
          ))}
        </div>
      </div>
    </PageBody>
  );
}
