import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { Skeleton } from "@ratel/design-system/states";

/** Explore while it loads (DESIGN.md, Loading): its real title, the time window and Add panel held, then a panel. */
export function ExploreSkeleton() {
  return (
    <Page>
      <span role="status" className="sr-only">
        Loading Explore…
      </span>
      <PageHeader
        title="Explore"
        actions={
          <>
            <Skeleton className="h-7 w-32" />
            <Skeleton className="h-7 w-24" />
          </>
        }
      />
      <PageBody wide>
        <div aria-hidden className="flex flex-col gap-4">
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-80 w-full" />
        </div>
      </PageBody>
    </Page>
  );
}
