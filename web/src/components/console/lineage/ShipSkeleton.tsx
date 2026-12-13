import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { Skeleton, TextPlaceholder } from "@ratel/design-system/states";

/** Ship's title and one line, drawn by the page and by its skeleton. */
export const SHIP_TITLE = "Ship";
/** Ship's name with `consoleRevamp` (FCI-39), under Fixes. */
export const SHIPPED_TITLE = "Shipped";
export const SHIP_DESCRIPTION = "What went live, and the fix each change came from.";

const HEAD = "h-9 border-b border-line px-3 text-xs font-medium whitespace-nowrap text-fg-subtle";

/**
 * Ship while it loads, in the shape it lands in: the page's real header (none of it waits on
 * data), the section whose title counts the changes, then the shipments table with its real
 * column heads and placeholder rows.
 */
export function ShipSkeleton() {
  return (
    <Page>
      <span role="status" className="sr-only">
        Loading shipped changes…
      </span>
      <PageHeader title={SHIP_TITLE} description={SHIP_DESCRIPTION} />
      <PageBody>
        <div aria-hidden className="flex flex-col gap-3">
          <div className="flex min-h-7 items-end">
            <span className="text-sm font-semibold">
              <TextPlaceholder className="w-36" />
            </span>
          </div>
          <table className="w-full border-separate border-spacing-0 text-ui">
            <thead>
              <tr>
                <th className={`${HEAD} text-left`}>Change</th>
                <th style={{ width: "40%" }} className={`${HEAD} text-left max-md:hidden`}>
                  From
                </th>
                <th style={{ width: "8rem" }} className={`${HEAD} text-right`}>
                  Shipped
                </th>
              </tr>
            </thead>
            <tbody>
              {Array.from({ length: 8 }, (_, index) => (
                <tr key={index}>
                  <td className="h-9 border-b border-line px-3">
                    <Skeleton
                      className={
                        index % 2 === 0 ? "h-3.5 w-64 max-w-full" : "h-3.5 w-48 max-w-full"
                      }
                    />
                  </td>
                  <td className="h-9 border-b border-line px-3 max-md:hidden">
                    <Skeleton className="h-3.5 w-40 max-w-full" />
                  </td>
                  <td className="h-9 border-b border-line px-3">
                    <Skeleton className="ml-auto h-3.5 w-14" />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </PageBody>
    </Page>
  );
}
