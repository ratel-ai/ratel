import { PageBody } from "@ratel/design-system/page-header";
import { Skeleton } from "@ratel/design-system/states";

/**
 * The MCP servers pages' bodies while they load (DESIGN.md, Loading). The pages draw their header
 * themselves, outside their Suspense.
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

/** The list: its rows. */
export function McpServersSkeleton() {
  return (
    <PageBody wide>
      <span role="status" className="sr-only">
        Loading MCP servers…
      </span>
      <Rows count={6} />
    </PageBody>
  );
}

/** One server: its numbers, then its tables. */
export function McpServerSkeleton() {
  return (
    <PageBody wide>
      <span role="status" className="sr-only">
        Loading…
      </span>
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
    </PageBody>
  );
}
