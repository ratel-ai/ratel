import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { Skeleton, TextPlaceholder } from "@ratel/design-system/states";
import { alertsCrumbs } from "@/lib/console/crumbs";

/** An incident while it loads: its real header, a placeholder where the incident decides the words. */
export function IncidentSkeleton() {
  return (
    <Page>
      <span role="status" className="sr-only">
        Loading the incident…
      </span>
      <PageHeader
        crumbs={alertsCrumbs()}
        title={<TextPlaceholder className="w-64" />}
        description={<TextPlaceholder className="w-80" />}
        actions={<Skeleton className="h-7 w-32" />}
      />
      <PageBody wide>
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-24 w-full" />
        <IncidentPartSkeleton />
      </PageBody>
    </Page>
  );
}

/** The chart or the matching traces while they read the traces. */
export function IncidentPartSkeleton() {
  return <Skeleton className="h-56 w-full" />;
}
