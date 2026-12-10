import { PageHeader } from "@ratel/design-system/page-header";
import { Skeleton, TextPlaceholder } from "@ratel/design-system/states";
import { GridCells } from "@/components/console/grid/GridCells";
import { DEFAULT_LAYOUT, visibleWidgets } from "@/lib/views/overview-layout/domain/layout";

/**
 * Overview while it loads: the same header, and the widgets where the default layout (what most
 * people have) puts them, so nothing moves when the data lands (DESIGN.md, Every state is designed).
 * The header is the page's own: its title is the project's name and its actions say how data
 * arrives, so those are held by placeholders of their size; there is no description.
 */
export function OverviewSkeleton() {
  return (
    <div data-page="v2" role="status" aria-busy="true" className="flex min-h-full flex-col">
      {/* Also the fallback for project pages without their own skeleton. */}
      <span className="sr-only">Loading page…</span>
      <PageHeader
        title={<TextPlaceholder className="w-40" />}
        actions={
          <>
            <OverviewStatusSkeleton />
            {/* Take the tour (hidden below md, as on the page). */}
            <Skeleton className="h-7 w-28 max-md:hidden" />
          </>
        }
      />
      <div
        aria-hidden
        className="flex max-w-[75rem] flex-col gap-8 px-6 py-6 lg:px-8"
        data-skeleton="recap"
      >
        <GridCells cards={visibleWidgets(DEFAULT_LAYOUT)}>{() => <WidgetSkeleton />}</GridCells>
      </div>
    </div>
  );
}

/**
 * One widget while its data loads: it fills its card edge to edge, with the card's corners, as the
 * widget's content will. The page's skeleton and the streamed grid draw the same, so nothing moves
 * when one replaces the other. It fits the smallest cell, so it never reaches over the next card.
 */
export function WidgetSkeleton({ label }: { label?: string }) {
  return (
    <div role={label ? "status" : undefined} className="flex h-full min-h-32 flex-col">
      {label ? <span className="sr-only">{label}</span> : null}
      <Skeleton className="min-h-24 flex-1 rounded-lg" />
    </div>
  );
}

/**
 * The header's own actions while the Overview's data loads: the telemetry status (a dot and a few
 * words), the 7 / 30 days switch, then Edit. Also the streamed page's fallback for them.
 */
export function OverviewStatusSkeleton() {
  return (
    <>
      <span aria-hidden className="inline-flex items-center gap-1.5 text-ui">
        <span className="size-1.5 shrink-0 rounded-full bg-hover" />
        <TextPlaceholder className="w-24" />
      </span>
      <Skeleton className="h-7.5 w-28" />
      <Skeleton className="h-7 w-16" />
    </>
  );
}
