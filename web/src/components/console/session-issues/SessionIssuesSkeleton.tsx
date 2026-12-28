import { Skeleton } from "@ratel/design-system/states";

/**
 * The page's body while it loads (the page draws its header itself): the five figures, the switch
 * between the lists and the rows of the open one.
 */
export function SessionIssuesSkeleton() {
  return (
    <div aria-hidden className="flex flex-col gap-6">
      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-line bg-line lg:grid-cols-5">
        {Array.from({ length: 5 }, (_, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: placeholders with no identity of their own
          <div key={i} className="flex flex-col gap-2 bg-app p-4 max-lg:last:col-span-2">
            <Skeleton className="h-3 w-24" />
            <Skeleton className="h-7 w-16" />
            <Skeleton className="h-3 w-28" />
          </div>
        ))}
      </div>
      <div className="flex flex-col gap-3">
        <Skeleton className="h-7 w-64" />
        <div className="flex flex-col">
          {Array.from({ length: 8 }, (_, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: placeholders with no identity of their own
            <div key={i} className="flex h-12 items-center gap-6 border-b border-line px-3">
              <Skeleton className="h-3 w-2/5" />
              <Skeleton className="ml-auto h-3 w-12" />
              <Skeleton className="h-3 w-12" />
              <Skeleton className="h-3 w-16 max-md:hidden" />
              <Skeleton className="h-3 w-16" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
