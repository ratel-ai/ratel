import { Page, PageBody } from "@ratel/design-system/page-header";
import { Skeleton } from "@ratel/design-system/states";
import { Suspense } from "react";
import { DashboardsActions } from "@/components/console/dashboards/DashboardsListView";
import { DashboardsListSkeleton } from "@/components/console/dashboards/DashboardsSkeletons";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { askConfigured } from "@/lib/views/ask/model";
import { DashboardsList } from "./list";
import { readDashboards } from "./reads";

export const metadata = { title: "Dashboards" };

type ScopedDashboardsPageProps = {
  params: Promise<{ projectId: string }>;
};

/**
 * The project's dashboards.
 *
 * Synchronous: the page draws its header, its actions in a small Suspense (Create dashboard shows
 * once the page knows there are dashboards), then the list in its own, so the prefetched App
 * Shell carries the header and a click shows it at once.
 */
export default function ScopedDashboardsPage({ params }: ScopedDashboardsPageProps) {
  return (
    <Page>
      <ConsoleHeader
        title="Dashboards"
        actions={
          <Suspense fallback={<Skeleton className="h-7 w-28" />}>
            {params.then(({ projectId }) => (
              <DashboardsHeaderActions projectId={projectId} />
            ))}
          </Suspense>
        }
      />
      <PageBody>
        <Suspense fallback={<DashboardsListSkeleton />}>
          {params.then(({ projectId }) => (
            <DashboardsList projectId={projectId} />
          ))}
        </Suspense>
      </PageBody>
    </Page>
  );
}

async function DashboardsHeaderActions({ projectId }: { projectId: string }) {
  const read = await readDashboards(projectId);
  if (!read) return null;
  return (
    <DashboardsActions
      projectId={read.scope.project.id}
      hasDashboards={read.dashboards.length > 0}
      // A support session may not ask for a draft.
      ask={askConfigured() && !read.restricted}
    />
  );
}
