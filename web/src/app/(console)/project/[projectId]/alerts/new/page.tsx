import { Page, PageBody } from "@ratel/design-system/page-header";
import { Suspense } from "react";
import { NewAlertSkeleton } from "@/components/console/alerts/AlertsSkeletons";
import { ALERTS_DESCRIPTION } from "@/components/console/alerts/alerts-copy";
import { NewAlertForm } from "@/components/console/alerts/NewAlertForm";
import { PropertyChoicesProvider } from "@/components/console/properties/PropertyChoicesProvider";
import { ScorerPickerProvider } from "@/components/console/scorers/ScorerPickerProvider";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
import { alertsCrumbs } from "@/lib/console/crumbs";
import {
  alertQueryOf,
  IN_FRAGMENT,
  NEW_ALERT_PARAM,
  PAGE_FILTERS_PARAM,
} from "@/lib/views/alerts/links";
import { parseAlertQuery } from "@/lib/views/alerts/parse-rule";
import { resolveAlertsPage } from "../context";
import { loadAlertForm } from "../form-data";

export const metadata = { title: "New alert" };

type NewAlertPageProps = {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/**
 * The empty form, or the form with a widget's metric and filter.
 *
 * Synchronous: the whole header is known, so it draws at once; the form waits on the metrics and
 * properties in its Suspense.
 */
export default function NewAlertPage({ params, searchParams }: NewAlertPageProps) {
  return (
    <Page>
      <ConsoleHeader crumbs={alertsCrumbs()} title="New alert" description={ALERTS_DESCRIPTION} />
      <PageBody>
        <Suspense fallback={<NewAlertSkeleton />}>
          {Promise.all([params, searchParams]).then(([{ projectId }, search]) => (
            <NewAlertBody
              projectId={projectId}
              start={search[NEW_ALERT_PARAM]}
              pageFilters={Boolean(search[PAGE_FILTERS_PARAM])}
            />
          ))}
        </Suspense>
      </PageBody>
    </Page>
  );
}

async function NewAlertBody({
  projectId,
  start,
  pageFilters,
}: {
  projectId: string;
  /** The `new` parameter: a widget's metric and filter, or the mark that they are in the hash. */
  start: string | string[] | undefined;
  pageFilters: boolean;
}) {
  const page = await resolveAlertsPage(projectId);
  if (!page)
    return (
      <DatabaseUnavailableNotice>
        Alerts need a database. Set DATABASE_URL to connect one.
      </DatabaseUnavailableNotice>
    );
  const { scorers, properties, usage, form } = await loadAlertForm(page);
  const inFragment = start === IN_FRAGMENT;
  const query = parseAlertQuery(
    typeof start === "string" && !inFragment ? alertQueryOf(start) : null,
  );
  return (
    <ScorerPickerProvider projectId={page.projectId} data={scorers}>
      <PropertyChoicesProvider projectId={page.projectId} choices={properties} usage={usage}>
        <NewAlertForm
          projectId={page.projectId}
          start={query.ok ? query.query : null}
          inFragment={inFragment}
          pageFilters={pageFilters}
          {...form}
        />
      </PropertyChoicesProvider>
    </ScorerPickerProvider>
  );
}
