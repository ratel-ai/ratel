import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { Skeleton, TextPlaceholder } from "@ratel/design-system/states";

/** The reports the page sums up, one row each. */
const REPORTS = ["self-corrections", "hallucinations", "sentiment"] as const;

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
          {REPORTS.map((report) => (
            <div key={report} className="flex items-center justify-between gap-2 p-4">
              <Skeleton className="h-4 w-32" />
              <Skeleton className="h-4 w-56" />
            </div>
          ))}
        </div>
      </PageBody>
    </Page>
  );
}
