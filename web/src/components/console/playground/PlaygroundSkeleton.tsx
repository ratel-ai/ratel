import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { Skeleton } from "@ratel/design-system/states";
import { Search } from "lucide-react";
import { FirstRun } from "@/components/console/playground/FirstRun";
import { catalogCrumbs } from "@/lib/console/crumbs";

/** Test a search's title and one line, the same in the page and its skeleton. */
export const PLAYGROUND_TITLE = "Test a search";
export const PLAYGROUND_DESCRIPTION = "See which tools your agent finds for an ask, and why.";

/**
 * Test a search while it loads, in the shape it lands in: the page's real header, the search box's
 * own frame (the ask, the match settings and Search held in place), the suggested asks' row, and
 * the first-run panel itself, which needs no data. Only what reads the catalog is a placeholder.
 */
export function PlaygroundSkeleton() {
  return (
    <Page>
      <span role="status" className="sr-only">
        Loading Test a search…
      </span>
      <PageHeader
        crumbs={catalogCrumbs()}
        title={PLAYGROUND_TITLE}
        description={PLAYGROUND_DESCRIPTION}
      />
      <PageBody>
        <div aria-hidden className="flex flex-col gap-3">
          <div className="rounded-lg border border-line-strong bg-raised">
            <div className="flex items-start gap-2.5 px-3 pt-3">
              <Search strokeWidth={1.5} className="mt-0.5 size-4 shrink-0 text-fg-subtle" />
              <div className="h-6 w-full" />
            </div>
            <div className="flex items-center gap-1 px-2 pt-2 pb-2">
              <Skeleton className="h-7 w-28" />
              <Skeleton className="ml-auto h-8 w-20" />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-fg-subtle">Try</span>
            {["w-48", "w-56", "w-40"].map((width) => (
              <Skeleton key={width} className={`h-7 ${width}`} />
            ))}
          </div>
        </div>
        <FirstRun />
      </PageBody>
    </Page>
  );
}
