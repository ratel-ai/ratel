import { Skeleton } from "@ratel/design-system/states";

/**
 * An incident's body while it loads: the status strip, the numbers, then a part. The page draws
 * its header outside its Suspense, a placeholder where the incident decides the words.
 */
export function IncidentSkeleton() {
  return (
    <>
      <span role="status" className="sr-only">
        Loading the incident…
      </span>
      <Skeleton className="h-12 w-full" />
      <Skeleton className="h-24 w-full" />
      <IncidentPartSkeleton />
    </>
  );
}

/** The chart or the matching traces while they read the traces. */
export function IncidentPartSkeleton() {
  return <Skeleton className="h-56 w-full" />;
}
