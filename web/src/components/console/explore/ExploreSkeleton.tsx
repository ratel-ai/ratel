import { PageBody } from "@ratel/design-system/page-header";
import { Skeleton } from "@ratel/design-system/states";

/** Explore's header actions before the panels load: the time window and Add panel held. */
export function ExploreActionsSkeleton() {
  return (
    <>
      <Skeleton className="h-7 w-32" />
      <Skeleton className="h-7 w-24" />
    </>
  );
}

/** Explore's body while it loads (DESIGN.md, Loading), under the header the page draws: the filter row, then a panel. */
export function ExploreSkeleton() {
  return (
    <PageBody wide>
      <span role="status" className="sr-only">
        Loading Explore…
      </span>
      <div aria-hidden className="flex flex-col gap-4">
        <Skeleton className="h-8 w-full" />
        <Skeleton className="h-80 w-full" />
      </div>
    </PageBody>
  );
}
