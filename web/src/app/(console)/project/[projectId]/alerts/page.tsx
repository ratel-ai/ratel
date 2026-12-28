import { Page, PageBody } from "@ratel/design-system/page-header";
import { Skeleton } from "@ratel/design-system/states";
import { Suspense } from "react";
import { AlertsList, CreateAlertLink } from "@/components/console/alerts/AlertsList";
import { AlertsListSkeleton } from "@/components/console/alerts/AlertsSkeletons";
import { ALERTS_DESCRIPTION } from "@/components/console/alerts/alerts-copy";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
import { alertItem, readAlerts } from "./reads";

export const metadata = { title: "Alerts" };

type AlertsPageProps = { params: Promise<{ projectId: string }> };

/**
 * A project's alerts and their state.
 *
 * Synchronous: the page draws its header, then the list in a Suspense, so the prefetched App
 * Shell carries the header and a click shows it at once. Create alert shows once the page knows
 * there are alerts (the empty list offers it itself).
 */
export default function AlertsPage({ params }: AlertsPageProps) {
  return (
    <Page>
      <ConsoleHeader
        title="Alerts"
        description={ALERTS_DESCRIPTION}
        actions={
          <Suspense fallback={<Skeleton className="h-8 w-28" />}>
            {params.then(({ projectId }) => (
              <CreateAlertAction projectId={projectId} />
            ))}
          </Suspense>
        }
      />
      <PageBody wide>
        <Suspense fallback={<AlertsListSkeleton />}>
          {params.then(({ projectId }) => (
            <AlertsBody projectId={projectId} />
          ))}
        </Suspense>
      </PageBody>
    </Page>
  );
}

async function CreateAlertAction({ projectId }: { projectId: string }) {
  const read = await readAlerts(projectId);
  return read && read.rules.length > 0 ? <CreateAlertLink projectId={read.page.projectId} /> : null;
}

async function AlertsBody({ projectId }: { projectId: string }) {
  const read = await readAlerts(projectId);
  if (!read)
    return (
      <DatabaseUnavailableNotice>
        Alerts need a database. Set DATABASE_URL to connect one.
      </DatabaseUnavailableNotice>
    );
  return (
    <AlertsList
      projectId={read.page.projectId}
      now={new Date().toISOString()}
      alerts={read.rules.map(alertItem)}
    />
  );
}
