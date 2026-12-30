import { Skeleton } from "@ratel/design-system/states";

/** Keys for n placeholders that never move. */
function slots(count: number): string[] {
  return Array.from({ length: count }, (_, n) => `slot-${n}`);
}

/**
 * The Alerts pages' bodies while they load (DESIGN.md, Loading): the body's shape. Each page draws
 * its real header itself, outside its Suspense, so a skeleton never draws one.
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

/** Alerts' body: the list. */
export function AlertsListSkeleton() {
  return (
    <div>
      <Status />
      <Rows count={6} />
    </div>
  );
}

/** One alert's body: its form and its history. */
export function AlertSkeleton() {
  return (
    <>
      <div>
        <Status />
        <FormFields />
      </div>
      <Rows count={4} />
    </>
  );
}

/** New alert's body: the form waits on the metrics and properties. */
export function NewAlertSkeleton() {
  return (
    <div>
      <Status />
      <FormFields />
    </div>
  );
}
