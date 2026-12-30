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

export function HarnessPartSkeleton() {
  return (
    <div aria-hidden className="flex flex-col gap-4">
      <Skeleton className="h-48 w-full" />
      <Skeleton className="h-72 w-full" />
    </div>
  );
}

export function HarnessRunSkeleton() {
  return (
    <div aria-hidden className="flex flex-col gap-8">
      <Skeleton className="h-5 w-96 max-w-full" />
      <div className="grid gap-4 md:grid-cols-2">
        {["baseline", "candidate"].map((arm) => (
          <Skeleton key={arm} className="h-72 w-full" />
        ))}
      </div>
      <Skeleton className="h-64 w-full" />
    </div>
  );
}
