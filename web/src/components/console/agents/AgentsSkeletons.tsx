import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { Skeleton, TextPlaceholder } from "@ratel/design-system/states";

/**
 * The Agents and MCP servers pages while they load (DESIGN.md, Loading): the page's real header,
 * the window control held, a placeholder only where the agent or server names the page.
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

/** One agent or server: the crumb to its list, its name waiting, then its numbers and tables. */
export function EntityDetailSkeleton({ list }: { list: string }) {
  return (
    <Page>
      <span role="status" className="sr-only">
        Loading…
      </span>
      <PageHeader
        crumbs={[{ label: list }]}
        title={<TextPlaceholder className="w-56" />}
        actions={<Skeleton className="h-7 w-32" />}
      />
      <PageBody wide>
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
    </Page>
  );
}
