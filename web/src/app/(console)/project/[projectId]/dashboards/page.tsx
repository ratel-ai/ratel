import { Suspense } from "react";
import { DashboardsListSkeleton } from "@/components/console/dashboards/DashboardsSkeletons";
import { DashboardsList } from "./list";

export const metadata = { title: "Dashboards" };

type ScopedDashboardsPageProps = {
  params: Promise<{ projectId: string }>;
};

/**
 * The project's dashboards.
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function ScopedDashboardsPage(props: ScopedDashboardsPageProps) {
  return (
    <Suspense fallback={<DashboardsListSkeleton />}>
      <ScopedDashboardsPageContent {...props} />
    </Suspense>
  );
}

async function ScopedDashboardsPageContent({ params }: ScopedDashboardsPageProps) {
  const { projectId } = await params;
  return <DashboardsList projectId={projectId} />;
}
