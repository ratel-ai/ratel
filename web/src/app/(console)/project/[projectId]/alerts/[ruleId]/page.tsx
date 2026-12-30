import { Page, PageBody } from "@ratel/design-system/page-header";
import { Skeleton, TextPlaceholder } from "@ratel/design-system/states";
import { Suspense } from "react";
import { AlertDetail, AlertHeaderActions } from "@/components/console/alerts/AlertDetail";
import { AlertForm } from "@/components/console/alerts/AlertForm";
import { AlertSkeleton } from "@/components/console/alerts/AlertsSkeletons";
import { PropertyChoicesProvider } from "@/components/console/properties/PropertyChoicesProvider";
import { ChangesBeforeAlert } from "@/components/console/repositories/ChangesBeforeAlert";
import { ScorerPickerProvider } from "@/components/console/scorers/ScorerPickerProvider";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
import { alertsCrumbs } from "@/lib/console/crumbs";
import { getDb } from "@/lib/platform/db/client";
import { changesBeforeAlert, lastFiredAt } from "@/lib/views/alerts/changes";
import { conditionText, unitOf } from "@/lib/views/alerts/format";
import { judgeChangeWait } from "@/lib/views/alerts/judge-change";
import { listAlertEvents } from "@/lib/views/alerts/store";
import { listIncidents } from "@/lib/views/incidents/store";
import { listGithubEvents } from "@/lib/views/repositories";
import { loadAlertForm } from "../form-data";
import { alertItem, readAlert } from "../reads";

export const metadata = { title: "Alert" };

/** The rule's incidents the page lists: the open one first, then the newest. */
const INCIDENTS_SHOWN = 20;

type AlertPageProps = {
  params: Promise<{ projectId: string; ruleId: string }>;
};

type AlertIds = { projectId: string; ruleId: string };

/**
 * One alert: its open incident, its state, its form, the changes before it fired (with the flag),
 * its incidents and its history.
 *
 * Synchronous: the header (the crumb to Alerts at once, the alert's name, condition and actions
 * each in a small Suspense) and the body in its own, so a click shows the header before any read.
 */
export default function AlertPage({ params }: AlertPageProps) {
  return (
    <Page>
      <ConsoleHeader
        crumbs={alertsCrumbs()}
        title={
          <Suspense fallback={<TextPlaceholder className="w-56" />}>
            {params.then((ids) => (
              <AlertName {...ids} />
            ))}
          </Suspense>
        }
        description={
          <Suspense fallback={<TextPlaceholder className="w-80" />}>
            {params.then((ids) => (
              <AlertCondition {...ids} />
            ))}
          </Suspense>
        }
        actions={
          <Suspense fallback={<Skeleton className="h-7 w-28" />}>
            {params.then((ids) => (
              <AlertActions {...ids} />
            ))}
          </Suspense>
        }
      />
      <PageBody wide>
        <Suspense fallback={<AlertSkeleton />}>
          {params.then((ids) => (
            <AlertBody {...ids} />
          ))}
        </Suspense>
      </PageBody>
    </Page>
  );
}

async function AlertName({ projectId, ruleId }: AlertIds) {
  const read = await readAlert(projectId, ruleId);
  return read ? read.rule.name : "Alert";
}

async function AlertCondition({ projectId, ruleId }: AlertIds) {
  const read = await readAlert(projectId, ruleId);
  return read ? conditionText(read.rule, read.rule) : null;
}

async function AlertActions({ projectId, ruleId }: AlertIds) {
  const read = await readAlert(projectId, ruleId);
  return read ? (
    <AlertHeaderActions projectId={read.page.projectId} alert={alertItem(read.rule)} />
  ) : null;
}

async function AlertBody({ projectId, ruleId }: AlertIds) {
  const read = await readAlert(projectId, ruleId);
  if (!read)
    return (
      <DatabaseUnavailableNotice>
        Alerts need a database. Set DATABASE_URL to connect one.
      </DatabaseUnavailableNotice>
    );
  const { page, rule } = read;
  const [{ scorers, properties, usage, form }, events, incidents, waits] = await Promise.all([
    loadAlertForm(page),
    listAlertEvents(page.projectId, rule.id),
    listIncidents(page.projectId, undefined, { ruleId: rule.id, limit: INCIDENTS_SHOWN }),
    judgeChangeWait(page.projectId, rule, new Date(), getDb()),
  ]);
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
      alert={alertItem(rule)}
      waits={waits}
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
