import { Skeleton } from "@ratel/design-system/states";

/**
 * A fix's eval gate body while it loads: the numbers and the runs. The page draws its header
 * itself (Improvements / Fixes, a placeholder where the fix's name goes, its one line), outside
 * its Suspense, so the skeleton draws none.
 */
export function FixEvalSkeleton() {
  return (
    <>
      <span role="status" className="sr-only">
        Loading the eval gate…
      </span>
      <Skeleton className="h-12 w-full" />
      <Skeleton className="h-24 w-full" />
      <div className="flex flex-col gap-2">
        {Array.from({ length: 8 }, (_, index) => (
          <Skeleton key={index} className="h-9 w-full" />
        ))}
      </div>
    </>
  );
}
