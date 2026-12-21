import { Page } from "@ratel/design-system/page-header";
import { Skeleton } from "@ratel/design-system/states";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { OrgSkeleton } from "@/components/console/org/OrgSkeleton";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { composition } from "@/lib/composition";

export const metadata = { title: "Organizations" };

/**
 * The edition's organizations directory, where it has several; with one organization the
 * organizations list is the console's entry.
 *
 * Synchronous: the page draws its header (the edition's actions in a small Suspense), then the
 * edition's body in a Suspense, so a click shows the header before any read.
 */
export default function OrganizationsRoute() {
  return (
    <Page>
      <ConsoleHeader
        title="Organizations"
        actions={
          <Suspense fallback={<Skeleton className="h-8 w-40" />}>
            <OrganizationsActions />
          </Suspense>
        }
      />
      <Suspense fallback={<OrgSkeleton variant="organizations" body />}>
        <OrganizationsBody />
      </Suspense>
    </Page>
  );
}

async function OrganizationsActions() {
  const Actions = (await composition.ui?.())?.OrganizationsPageActions;
  return Actions ? <Actions /> : null;
}

async function OrganizationsBody() {
  const Organizations = (await composition.ui?.())?.OrganizationsPage;
  if (!Organizations) redirect("/");
  return <Organizations />;
}
