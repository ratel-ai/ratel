import { Skeleton, TextPlaceholder } from "@ratel/design-system/states";
import { GridCells } from "@/components/console/grid/GridCells";
import { DEFAULT_LAYOUT, visibleWidgets } from "@/lib/views/overview-layout/domain/layout";

/**
 * Overview's body while it loads: the widgets where the default layout (what most people have)
 * puts them, so nothing moves when the data lands (DESIGN.md, Every state is designed). The page
 * draws the header (the project's name, the status, the tour) before any read.
 */
export function OverviewSkeleton() {
  return (
    <div role="status" aria-busy="true" data-skeleton="recap">
      <span className="sr-only">Loading page…</span>
      <div aria-hidden>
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
 * words), then Edit. Also the streamed page's fallback for them.
 */
export function OverviewStatusSkeleton() {
  return (
    <>
      <span aria-hidden className="inline-flex items-center gap-1.5 text-ui">
        <span className="size-1.5 shrink-0 rounded-full bg-hover" />
        <TextPlaceholder className="w-24" />
      </span>
      <Skeleton className="h-7 w-16" />
    </>
  );
}
