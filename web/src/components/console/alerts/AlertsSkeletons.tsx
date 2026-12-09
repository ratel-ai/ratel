import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { Skeleton, TextPlaceholder } from "@ratel/design-system/states";
import { alertsCrumbs } from "@/lib/console/crumbs";
import { ALERTS_DESCRIPTION, NewAlertFrame } from "./NewAlertFrame";

/** Keys for n placeholders that never move. */
function slots(count: number): string[] {
  return Array.from({ length: count }, (_, n) => `slot-${n}`);
}

/**
 * The Alerts pages while they load (DESIGN.md, Loading): each page's real header, a placeholder
 * only where the alert decides the words, then the body's shape.
 */

function Status() {
  return (
    <span role="status" className="sr-only">
      Loading alerts…
    </span>
  );
}

function Rows({ count }: { count: number }) {
  return (
    <div aria-hidden className="flex flex-col gap-2">
      {slots(count).map((slot) => (
        <Skeleton key={slot} className="h-10 w-full" />
      ))}
    </div>
  );
}

/** A form's fields: a label above each input. */
function FormFields() {
  return (
    <div aria-hidden className="flex flex-col gap-5">
      {slots(4).map((slot) => (
        <div key={slot} className="flex flex-col gap-2">
          <Skeleton className="h-3 w-24" />
          <Skeleton className="h-9 w-full" />
        </div>
      ))}
      <Skeleton className="h-40 w-full" />
    </div>
  );
}

/** Alerts: the title and what an alert is, then the list. */
export function AlertsListSkeleton() {
  return (
    <Page>
      <Status />
      <PageHeader title="Alerts" description={ALERTS_DESCRIPTION} />
      <PageBody wide>
        <Rows count={6} />
      </PageBody>
    </Page>
  );
}

/** One alert: the crumb to Alerts, its name and condition waiting, then its form and history. */
export function AlertSkeleton() {
  return (
    <Page>
      <Status />
      <PageHeader
        crumbs={alertsCrumbs()}
        title={<TextPlaceholder className="w-56" />}
        description={<TextPlaceholder className="w-80" />}
        actions={<Skeleton className="h-7 w-28" />}
      />
      <PageBody>
        <FormFields />
        <Rows count={4} />
      </PageBody>
    </Page>
  );
}

/** New alert: its whole header is known, the form waits on the metrics and properties. */
export function NewAlertSkeleton() {
  return (
    <NewAlertFrame>
      <Status />
      <FormFields />
    </NewAlertFrame>
  );
}
