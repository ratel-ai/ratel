import { Suspense } from "react";
import { AlertsList } from "@/components/console/alerts/AlertsList";
import { AlertsListSkeleton } from "@/components/console/alerts/AlertsSkeletons";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { listAlertRules } from "@/lib/views/alerts/store";
import { resolveAlertsPage } from "./context";

export const metadata = { title: "Alerts" };

type AlertsPageProps = { params: Promise<{ projectId: string }> };

/**
 * A project's alerts and their state.
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function AlertsPage(props: AlertsPageProps) {
  return (
    <Suspense fallback={<AlertsListSkeleton />}>
      <AlertsPageContent {...props} />
    </Suspense>
  );
}

async function AlertsPageContent({ params }: AlertsPageProps) {
  const page = await resolveAlertsPage((await params).projectId);
  if (!page)
    return (
      <DatabaseUnavailable title="Alerts">
        Alerts need a database. Set DATABASE_URL to connect one.
      </DatabaseUnavailable>
    );
  const rules = await listAlertRules(page.projectId);
  return (
    <AlertsList
      projectId={page.projectId}
      now={new Date().toISOString()}
      alerts={rules.map(({ stateChangedAt, ...rule }) => ({
        ...rule,
        stateChangedAt: stateChangedAt?.toISOString() ?? null,
      }))}
    />
  );
}
