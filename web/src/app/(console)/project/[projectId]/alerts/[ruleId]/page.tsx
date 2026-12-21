import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AlertDetail } from "@/components/console/alerts/AlertDetail";
import { AlertForm } from "@/components/console/alerts/AlertForm";
import { AlertSkeleton } from "@/components/console/alerts/AlertsSkeletons";
import { PropertyChoicesProvider } from "@/components/console/properties/PropertyChoicesProvider";
import { ChangesBeforeAlert } from "@/components/console/repositories/ChangesBeforeAlert";
import { ScorerPickerProvider } from "@/components/console/scorers/ScorerPickerProvider";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { parseProjectUuid } from "@/lib/platform/projects/queries";
import { changesBeforeAlert, lastFiredAt } from "@/lib/views/alerts/changes";
import { unitOf } from "@/lib/views/alerts/format";
import { getAlertRule, listAlertEvents } from "@/lib/views/alerts/store";
import { listIncidents } from "@/lib/views/incidents/store";
import { listGithubEvents } from "@/lib/views/repositories";
import { resolveAlertsPage } from "../context";
import { loadAlertForm } from "../form-data";

export const metadata = { title: "Alert" };

/** The rule's incidents the page lists: the open one first, then the newest. */
const INCIDENTS_SHOWN = 20;

type AlertPageProps = {
  params: Promise<{ projectId: string; ruleId: string }>;
};

/**
 * One alert: its open incident, its state, its form, the changes before it fired (with the flag),
 * its incidents and its history.
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function AlertPage(props: AlertPageProps) {
  return (
    <Suspense fallback={<AlertSkeleton />}>
      <AlertPageContent {...props} />
    </Suspense>
  );
}

async function AlertPageContent({ params }: AlertPageProps) {
  const { projectId, ruleId } = await params;
  const page = await resolveAlertsPage(projectId);
  if (!page)
    return (
      <DatabaseUnavailable title="Alert">
        Alerts need a database. Set DATABASE_URL to connect one.
      </DatabaseUnavailable>
    );
  const id = parseProjectUuid(ruleId);
  const rule = id ? await getAlertRule(page.projectId, id) : null;
  if (!rule) notFound();
  const [{ scorers, properties, usage, form }, events, incidents] = await Promise.all([
    loadAlertForm(page),
    listAlertEvents(page.projectId, rule.id),
    listIncidents(page.projectId, undefined, { ruleId: rule.id, limit: INCIDENTS_SHOWN }),
  ]);
  const { stateChangedAt, ...shown } = rule;
  const firedAt = lastFiredAt(events);
  const changes = firedAt
    ? await changesBeforeAlert(page.projectId, firedAt, (projectId, filter) =>
        listGithubEvents(projectId, filter),
      )
    : null;
  return (
    <AlertDetail
      projectId={page.projectId}
      now={new Date().toISOString()}
      alert={{ ...shown, stateChangedAt: stateChangedAt?.toISOString() ?? null }}
      events={events.map((event) => ({ ...event, at: event.at.toISOString() }))}
      incidents={incidents.map(
        ({ id, openedAt, resolvedAt, resolution, fireValue, peakValue, operator, query }) => ({
          id,
          openedAt: openedAt.toISOString(),
          resolvedAt: resolvedAt?.toISOString() ?? null,
          resolution,
          fireValue,
          peakValue,
          operator,
          // The incident's own measure: the rule may measure another since.
          unit: unitOf(query),
        }),
      )}
      changes={
        firedAt && changes ? (
          <ChangesBeforeAlert firedAt={firedAt.toISOString()} changes={changes} />
        ) : null
      }
    >
      <ScorerPickerProvider projectId={page.projectId} data={scorers}>
        <PropertyChoicesProvider projectId={page.projectId} choices={properties} usage={usage}>
          <AlertForm projectId={page.projectId} rule={rule} start={null} {...form} />
        </PropertyChoicesProvider>
      </ScorerPickerProvider>
    </AlertDetail>
  );
}
