import { Page } from "@ratel/design-system/page-header";
import { Skeleton } from "@ratel/design-system/states";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { OrgSkeleton } from "@/components/console/org/OrgSkeleton";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { composition } from "@/lib/composition";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Blocking, the redirect of an edition without a directory answers 307 before anything streams.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

export const metadata = { title: "Organizations" };

/**
 * The edition's organizations directory, where it has several; with one organization the
 * organizations list is the console's entry. Without the edition's directory (the open-source
 * edition), the address redirects to that entry.
 *
 * With it, the page draws its header (the edition's actions in a small Suspense), then the
 * edition's body in a Suspense, so the header shows before any read of the body.
 */
export default async function OrganizationsPage() {
  const ui = await composition.ui?.();
  const Organizations = ui?.OrganizationsPage;
  if (!Organizations) redirect("/");
  const Actions = ui?.OrganizationsPageActions;
  return (
    <Page>
      <ConsoleHeader
        title="Organizations"
        actions={
          Actions ? (
            <Suspense fallback={<Skeleton className="h-8 w-40" />}>
              <Actions />
            </Suspense>
          ) : null
        }
      />
      <Suspense fallback={<OrgSkeleton variant="organizations" body />}>
        <Organizations />
      </Suspense>
    </Page>
  );
}
