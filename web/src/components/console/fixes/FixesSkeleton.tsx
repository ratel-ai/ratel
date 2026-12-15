import { PageHeader } from "@ratel/design-system/page-header";
import { Skeleton } from "@ratel/design-system/states";
import { FIXES_DESCRIPTION, FIXES_HEADER } from "./FixesPage";

/**
 * Fixes while it loads: the real header, the count and the filters, and the two tables (tested,
 * not tested yet) in their final places, so nothing moves when the data lands (DESIGN.md, Loading).
 */
export function FixesSkeleton() {
  return (
    <div data-page="v2" role="status" aria-busy="true" className="flex min-h-full flex-col">
      <span className="sr-only">Loading fixes…</span>
      {/* The header is the page's own: nothing in it waits on data. */}
      <PageHeader className={FIXES_HEADER} title="Need you" description={FIXES_DESCRIPTION} />
      <div aria-hidden className="flex flex-col gap-8 px-6 py-6 lg:px-8">
        <div className="flex flex-wrap items-center gap-3">
          <Skeleton className="size-2" />
          <Skeleton className="h-7 w-10" />
          <Skeleton className="h-3 w-24" />
          <span className="ml-auto flex gap-2">
            <Skeleton className="h-8 w-28" />
            <Skeleton className="h-8 w-28" />
            <Skeleton className="h-8 w-28" />
          </span>
        </div>
        {[4, 6].map((rows, table) => (
          <div key={table} className="flex flex-col gap-3">
            <Skeleton className="h-4 w-48" />
            <div className="rounded-lg border border-line">
              <div className="flex h-9 items-center gap-6 border-b border-line px-4">
                <Skeleton className="h-3 w-10" />
                <Skeleton className="ml-auto h-3 w-16 max-lg:hidden" />
                {table === 0 ? <Skeleton className="h-3 w-24 max-md:hidden" /> : null}
                <Skeleton className="h-3 w-16 max-sm:hidden" />
              </div>
              {Array.from({ length: rows }, (_, row) => (
                <div
                  key={row}
                  className="flex h-14 items-center gap-6 border-b border-line px-4 last:border-b-0"
                >
                  <div className="flex w-2/5 min-w-0 items-start gap-2.5">
                    <Skeleton className="size-4 shrink-0" />
                    <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                      <Skeleton className="h-3 w-4/5" />
                      <Skeleton className="h-2.5 w-3/5" />
                    </div>
                  </div>
                  <Skeleton className="ml-auto h-3 w-48 max-lg:hidden" />
                  {table === 0 ? <Skeleton className="h-3 w-32 max-md:hidden" /> : null}
                  <Skeleton className="h-3 w-20 max-sm:hidden" />
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
