import { Page, PageBody } from "@ratel/design-system/page-header";
import { Skeleton, TextPlaceholder } from "@ratel/design-system/states";
import { Suspense } from "react";
import { IncidentChart } from "@/components/console/incidents/IncidentChart";
import {
  IncidentActions,
  IncidentDetail,
  IncidentReadFailed,
  IncidentRuleCrumb,
} from "@/components/console/incidents/IncidentDetail";
import { IncidentMatches } from "@/components/console/incidents/IncidentMatches";
import {
  IncidentPartSkeleton,
  IncidentSkeleton,
} from "@/components/console/incidents/IncidentSkeleton";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
import { alertsCrumbs } from "@/lib/console/crumbs";
import { getLogger } from "@/lib/platform/logger";
import { conditionText } from "@/lib/views/alerts/format";
import {
  type IncidentPage as IncidentPageData,
  loadIncidentChart,
  loadIncidentMatches,
} from "@/lib/views/incidents/page";
import { readIncidentPage } from "../../reads";

export const metadata = { title: "Incident" };

const logger = getLogger("alerts/incident-page");

type IncidentPageProps = {
  params: Promise<{ projectId: string; incidentId: string }>;
};

type IncidentIds = { projectId: string; incidentId: string };

/**
 * One incident of an alert rule (RTL-2426): what fired, the measure around it, its matching
 * traces, its timeline and its related dashboards. `get_incident` reads the same.
 *
 * Synchronous: the header (the crumb to Alerts at once; the alert's crumb, the title, the
 * condition and the actions each in a small Suspense) and the body in its own, so a click shows
 * the header before any read.
 */
export default function IncidentPage({ params }: IncidentPageProps) {
  return (
    <Page>
      <ConsoleHeader
        crumbs={alertsCrumbs()}
        dataCrumb={
          <Suspense fallback={<TextPlaceholder className="w-32" />}>
            {params.then((ids) => (
              <RuleCrumb {...ids} />
            ))}
          </Suspense>
        }
        title={
          <Suspense fallback={<TextPlaceholder className="w-64" />}>
            {params.then((ids) => (
              <IncidentTitle {...ids} />
            ))}
          </Suspense>
        }
        description={
          <Suspense fallback={<TextPlaceholder className="w-80" />}>
            {params.then((ids) => (
              <IncidentCondition {...ids} />
            ))}
          </Suspense>
        }
        actions={
          <Suspense fallback={<Skeleton className="h-7 w-32" />}>
            {params.then((ids) => (
              <IncidentHeaderActions {...ids} />
            ))}
          </Suspense>
        }
      />
      <PageBody wide>
        <Suspense fallback={<IncidentSkeleton />}>
          {params.then((ids) => (
            <IncidentBody {...ids} />
          ))}
        </Suspense>
      </PageBody>
    </Page>
  );
}

async function RuleCrumb({ projectId, incidentId }: IncidentIds) {
  const read = await readIncidentPage(projectId, incidentId);
  if (!read) return "Alert";
  const { incident, links } = read.incident;
  return <IncidentRuleCrumb name={incident.ruleName} href={links.alert} />;
}

async function IncidentTitle({ projectId, incidentId }: IncidentIds) {
  const read = await readIncidentPage(projectId, incidentId);
  return read ? `Incident: ${read.incident.incident.ruleName}` : "Incident";
}

async function IncidentCondition({ projectId, incidentId }: IncidentIds) {
  const read = await readIncidentPage(projectId, incidentId);
  if (!read) return null;
  const { incident } = read.incident;
  return conditionText(incident, incident);
}

async function IncidentHeaderActions({ projectId, incidentId }: IncidentIds) {
  const read = await readIncidentPage(projectId, incidentId);
  return read ? <IncidentActions links={read.incident.links} /> : null;
}

async function IncidentBody({ projectId, incidentId }: IncidentIds) {
  const read = await readIncidentPage(projectId, incidentId);
  if (!read)
    return (
      <DatabaseUnavailableNotice>
        Alerts need a database. Set DATABASE_URL to connect one.
      </DatabaseUnavailableNotice>
    );
  const { incident, now } = read;
  return (
    <IncidentDetail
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
