import { Skeleton } from "@ratel/design-system/states";

/** The bodies of the Harness pages while they load. The page draws its header itself. */

export function HarnessListSkeleton() {
  return (
    <div aria-hidden className="flex flex-col gap-2">
      {[1, 2, 3, 4, 5, 6].map((row) => (
        <Skeleton key={row} className="h-10 w-full" />
      ))}
    </div>
  );
}

export function HarnessRunSkeleton() {
  return (
    <div aria-hidden className="flex flex-col gap-8">
      <Skeleton className="h-5 w-96 max-w-full" />
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        {["baseline", "prompt", "playbook", "both"].map((arm) => (
          <Skeleton key={arm} className="h-72 w-full" />
        ))}
      </div>
      <Skeleton className="h-64 w-full" />
    </div>
  );
}
