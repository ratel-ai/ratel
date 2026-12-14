import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { Skeleton, TextPlaceholder } from "@ratel/design-system/states";

/** All Insights while it loads: the page's header, its window held, then one row per report. */
export function InsightsSkeleton() {
  return (
    <Page>
      <span role="status" className="sr-only">
        Loading insights…
      </span>
      <PageHeader title="All Insights" description={<TextPlaceholder className="w-24" />} />
      <PageBody>
        <div aria-hidden className="divide-y divide-line rounded-lg border border-line">
          {Array.from({ length: 3 }, (_, index) => (
            <div key={index} className="flex items-center justify-between gap-2 p-4">
              <Skeleton className="h-4 w-32" />
              <Skeleton className="h-4 w-56" />
            </div>
          ))}
        </div>
      </PageBody>
    </Page>
  );
}
