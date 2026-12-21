import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { Skeleton } from "@ratel/design-system/states";

/**
 * The Agents, Workflows and All Systems pages while they load (DESIGN.md, Loading). All Systems
 * still draws the page's real header in its skeleton (the window control held); the Agents and
 * Workflows pages draw their header first and use the body skeletons.
 */

/** Keys for n placeholders that never move. */
function slots(count: number): string[] {
  return Array.from({ length: count }, (_, n) => `slot-${n}`);
}

function Rows({ count }: { count: number }) {
  return (
    <div aria-hidden className="flex flex-col gap-2">
      {slots(count).map((slot) => (
        <Skeleton key={slot} className="h-14 w-full" />
      ))}
    </div>
  );
}

/** A list page: its title and window control, then the rows. */
export function EntityListSkeleton({ title }: { title: string }) {
  return (
    <Page>
      <span role="status" className="sr-only">
        Loading {title}…
      </span>
      <PageHeader title={title} actions={<Skeleton className="h-7 w-32" />} />
      <PageBody wide>
        <Rows count={6} />
      </PageBody>
    </Page>
  );
}

/** A list page's body while it loads, under the header its page draws: the rows. */
export function EntityListBodySkeleton() {
  return (
    <>
      <span role="status" className="sr-only">
        Loading…
      </span>
      <Rows count={6} />
    </>
  );
}

/** One agent's body while it loads, under the header its page draws: its numbers and tables. */
export function EntityDetailBodySkeleton() {
  return (
    <>
      <span role="status" className="sr-only">
        Loading…
      </span>
      <DetailRows />
    </>
  );
}

function DetailRows() {
  return (
    <>
      <div
        aria-hidden
        className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-line bg-line bg-clip-padding lg:grid-cols-4"
      >
        {slots(4).map((slot) => (
          <div key={slot} className="flex h-24 flex-col gap-2 bg-app p-4">
            <Skeleton className="h-3 w-16" />
            <Skeleton className="h-7 w-20" />
          </div>
        ))}
      </div>
      <Rows count={5} />
    </>
  );
}
