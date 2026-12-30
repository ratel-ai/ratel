import { Skeleton } from "@ratel/design-system/states";

/** The bodies of the Harness pages while they load. The page draws its header itself. */

/** The advice, and the place of the agent map. */
export function HarnessMapSkeleton() {
  return (
    <div aria-hidden className="flex flex-col gap-4">
      <Skeleton className="h-5 w-96 max-w-full" />
      <Skeleton className="aspect-[1080/520] min-h-[36rem] w-full lg:min-h-0" />
    </div>
  );
}

/** The summary, and what to ship below it. A part and a run open with the same view. */
export function HarnessResultSkeleton() {
  return (
    <div aria-hidden className="flex flex-col gap-6">
      <Skeleton className="h-52 w-full" />
      <Skeleton className="h-80 w-full" />
    </div>
  );
}
