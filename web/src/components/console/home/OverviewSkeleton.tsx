import { Skeleton, TextPlaceholder } from "@ratel/design-system/states";

/**
 * Overview's body until the agent's panel is there: one strip in its place, as tall as its smallest
 * state ("All quiet"). A card is taller, and only the read says which one it is: the widgets come
 * with the panel, so nothing on the page moves after it shows. The page draws the header (the
 * project's name, the status, the tour) before any read.
 */
export function OverviewSkeleton() {
  return (
    <div role="status" aria-busy="true" data-skeleton="recap">
      <span className="sr-only">Loading page…</span>
      <Skeleton className="h-24 rounded-2xl" />
    </div>
  );
}

/**
 * One widget while its data loads: it fills its card edge to edge, with the card's corners, as the
 * widget's content will. It fits the smallest cell, so it never reaches over the next card.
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
