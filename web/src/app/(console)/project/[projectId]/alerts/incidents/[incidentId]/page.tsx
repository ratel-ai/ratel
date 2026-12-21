import { notFound } from "next/navigation";
import { Suspense } from "react";
import { IncidentChart } from "@/components/console/incidents/IncidentChart";
import { IncidentDetail, IncidentReadFailed } from "@/components/console/incidents/IncidentDetail";
import { IncidentMatches } from "@/components/console/incidents/IncidentMatches";
import {
  IncidentPartSkeleton,
  IncidentSkeleton,
} from "@/components/console/incidents/IncidentSkeleton";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { getLogger } from "@/lib/platform/logger";
import { parseProjectUuid } from "@/lib/platform/projects/queries";
import {
  type IncidentPage as IncidentPageData,
  loadIncidentChart,
  loadIncidentMatches,
  readIncident,
} from "@/lib/views/incidents/page";
import { resolveAlertsPage } from "../../context";

export const metadata = { title: "Incident" };

const logger = getLogger("alerts/incident-page");

type IncidentPageProps = {
  params: Promise<{ projectId: string; incidentId: string }>;
};

/**
 * One incident of an alert rule (RTL-2426): what fired, the measure around it, its matching
 * traces, its timeline and its related dashboards. `get_incident` reads the same.
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function IncidentPage(props: IncidentPageProps) {
  return (
    <Suspense fallback={<IncidentSkeleton />}>
      <IncidentPageContent {...props} />
    </Suspense>
  );
}

async function IncidentPageContent({ params }: IncidentPageProps) {
  const { projectId, incidentId } = await params;
  const page = await resolveAlertsPage(projectId);
  if (!page)
    return (
      <DatabaseUnavailable title="Incident">
        Alerts need a database. Set DATABASE_URL to connect one.
      </DatabaseUnavailable>
    );
  const id = parseProjectUuid(incidentId);
  const now = new Date();
  const incident = id ? await readIncident(page.projectId, id, { now }) : null;
  if (!incident) notFound();
  return (
    <IncidentDetail
      projectId={page.projectId}
      page={incident}
      now={now.toISOString()}
      chart={
        <Suspense fallback={<IncidentPartSkeleton />}>
          <ChartPart page={incident} now={now} />
        </Suspense>
      }
      matches={
        <Suspense fallback={<IncidentPartSkeleton />}>
          <MatchesPart page={incident} />
        </Suspense>
      }
    />
  );
}

/** The traces are read apart: a slow or failed read leaves the rest of the page. */
async function ChartPart({ page, now }: { page: IncidentPageData; now: Date }) {
  try {
    return (
      <IncidentChart incident={page.incident} chart={await loadIncidentChart(page.incident, now)} />
    );
  } catch (error) {
    logger.warn(
      { error: error instanceof Error ? error.name : "unknown" },
      "incident chart failed",
    );
    return <IncidentReadFailed what="chart" />;
  }
}

async function MatchesPart({ page }: { page: IncidentPageData }) {
  try {
    return (
      <IncidentMatches
        projectId={page.incident.projectId}
        result={await loadIncidentMatches(page)}
      />
    );
  } catch (error) {
    logger.warn(
      { error: error instanceof Error ? error.name : "unknown" },
      "incident traces failed",
    );
    return <IncidentReadFailed what="matching traces" />;
  }
}
