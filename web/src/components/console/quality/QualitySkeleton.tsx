import { Skeleton } from "@ratel/design-system/states";

/**
 * A Quality tab's body while it loads: the filter row and the list, so nothing moves when the
 * data lands (DESIGN.md, Loading). The page draws its header itself, outside its Suspense, so the
 * skeleton draws none.
 */
export function QualitySkeleton() {
  return (
    <div role="status" aria-busy="true" className="flex flex-col gap-3">
      <span className="sr-only">Loading quality…</span>
      <div aria-hidden className="flex items-center gap-2">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="ml-auto h-3 w-24" />
      </div>
      <div aria-hidden>
        <div className="flex h-9 items-center gap-6 border-b border-line px-3">
          <Skeleton className="h-3 w-16" />
          <Skeleton className="ml-auto h-3 w-20" />
          <Skeleton className="h-3 w-24" />
          <Skeleton className="h-3 w-16" />
        </div>
        {Array.from({ length: 8 }, (_, row) => (
          <div key={row} className="flex h-9 items-center gap-6 border-b border-line px-3">
            <Skeleton className="h-3 w-1/3" />
            <Skeleton className="ml-auto h-3 w-28" />
            <Skeleton className="h-3 w-32" />
            <Skeleton className="h-4 w-20" />
          </div>
        ))}
      </div>
    </div>
  );
}

/** The window menu and the run menu while the page reads its window and runs. */
export function QualityActionsSkeleton() {
  return (
    <>
      <Skeleton className="h-8 w-32" />
      <Skeleton className="h-8 w-36" />
    </>
  );
}
