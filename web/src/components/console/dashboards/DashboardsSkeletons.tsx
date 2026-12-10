import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { Skeleton, TextPlaceholder } from "@ratel/design-system/states";
import { dashboardsCrumbs } from "@/lib/console/crumbs";

/** Keys for n placeholders that never move. */
function slots(count: number): string[] {
  return Array.from({ length: count }, (_, n) => `slot-${n}`);
}

/**
 * The Dashboards pages while they load (DESIGN.md, Loading): each page's real header, a
 * placeholder only where the dashboard decides the words, then the body's shape.
 */

/** Under the Templates title. */
export const TEMPLATES_DESCRIPTION =
  "Start a dashboard from a set of widgets that already works. It is yours once made: change it as you like.";

function Status() {
  return (
    <span role="status" className="sr-only">
      Loading dashboards…
    </span>
  );
}

/** Dashboards: the title, then the list. */
export function DashboardsListSkeleton() {
  return (
    <Page>
      <Status />
      <PageHeader title="Dashboards" actions={<Skeleton className="h-7 w-28" />} />
      <PageBody wide>
        <div aria-hidden className="flex flex-col gap-2">
          {slots(5).map((slot) => (
            <Skeleton key={slot} className="h-10 w-full" />
          ))}
        </div>
      </PageBody>
    </Page>
  );
}

/** One dashboard: the crumb to Dashboards, its name waiting, the filter bar, then a grid of widgets. */
export function DashboardSkeleton() {
  return (
    <Page>
      <Status />
      <PageHeader
        crumbs={dashboardsCrumbs()}
        title={<TextPlaceholder className="w-56" />}
        actions={
          <>
            <Skeleton className="h-7 w-32" />
            <Skeleton className="size-7" />
            <Skeleton className="h-7 w-20" />
          </>
        }
      />
      <PageBody wide>
        <div aria-hidden className="flex flex-col gap-4">
          <Skeleton className="h-8 w-full" />
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {slots(6).map((slot) => (
              <Skeleton key={slot} className="h-56 w-full" />
            ))}
          </div>
        </div>
      </PageBody>
    </Page>
  );
}

/** Templates: the crumb, title and description, the search, then a grid of cards. */
export function TemplatesSkeleton() {
  return (
    <Page>
      <Status />
      <PageHeader
        title="Templates"
        crumbs={dashboardsCrumbs()}
        description={TEMPLATES_DESCRIPTION}
      />
      <PageBody className="gap-5">
        <div aria-hidden className="flex flex-col gap-5">
          <Skeleton className="h-8 w-full max-w-md" />
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {slots(6).map((slot) => (
              <Skeleton key={slot} className="h-40 w-full" />
            ))}
          </div>
        </div>
      </PageBody>
    </Page>
  );
}
