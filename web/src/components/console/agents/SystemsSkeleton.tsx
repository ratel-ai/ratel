import { PageBody } from "@ratel/design-system/page-header";
import { Skeleton } from "@ratel/design-system/states";

const ROWS = Array.from({ length: 6 }, (_, n) => `row-${n}`);

/** All Systems' body while it loads, under the header the page draws: the rows. */
export function SystemsSkeleton() {
  return (
    <PageBody wide>
      <span role="status" className="sr-only">
        Loading All Systems…
      </span>
      <div aria-hidden className="flex flex-col gap-2">
        {ROWS.map((row) => (
          <Skeleton key={row} className="h-14 w-full" />
        ))}
      </div>
    </PageBody>
  );
}
