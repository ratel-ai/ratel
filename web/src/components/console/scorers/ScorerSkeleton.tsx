import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { Skeleton, TextPlaceholder } from "@ratel/design-system/states";
import { dashboardsCrumbs } from "@/lib/console/crumbs";

/** A scorer while it loads (ScorerDetail): the crumb to Dashboards, its name and summary waiting. */
export function ScorerSkeleton() {
  return (
    <Page>
      <span role="status" className="sr-only">
        Loading scorer…
      </span>
      <PageHeader
        crumbs={dashboardsCrumbs()}
        title={<TextPlaceholder className="w-56" />}
        description={<TextPlaceholder className="w-80" />}
        actions={<Skeleton className="h-7 w-24" />}
      />
      <PageBody wide>
        <div aria-hidden className="flex flex-col gap-4">
          <Skeleton className="h-56 w-full" />
          <Skeleton className="h-40 w-full" />
        </div>
      </PageBody>
    </Page>
  );
}
