import { Page, PageBody } from "@ratel/design-system/page-header";
import { permanentRedirect } from "next/navigation";
import { Suspense } from "react";
import { FIXES_PAGE_HEADER } from "@/components/console/fixes/FixesPage";
import { FixesSkeleton } from "@/components/console/fixes/FixesSkeleton";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { fixHref } from "@/lib/views/fixes/href";

type ImprovementsIndexPageProps = {
  params: Promise<{ projectId: string }>;
};

/**
 * Improvements has no index page of its own any more: Fixes is the one list
 * of what to change, and Agent health, Quality and Adaptive ranking each have
 * their own rail item. An old link here (including `/explore?tab=intents` or
 * `?tab=suggestions`, which the legacy redirects send to this path) lands on
 * Fixes; the retired parameters are dropped.
 *
 * The rail's Improvements row and every Improvements crumb lead here, so a click shows Fixes'
 * header and its body's skeleton at once while the redirect is decided.
 */
export default function ImprovementsIndexPage({ params }: ImprovementsIndexPageProps) {
  return (
    <Page>
      <ConsoleHeader {...FIXES_PAGE_HEADER} />
      <PageBody wide>
        <Suspense fallback={<FixesSkeleton />}>
          {params.then(({ projectId }) => (
            <ToFixes projectId={projectId} />
          ))}
        </Suspense>
      </PageBody>
    </Page>
  );
}

function ToFixes({ projectId }: { projectId: string }): never {
  permanentRedirect(fixHref(projectId));
}
