/**
 * Compare's body while it loads, under the header the page draws: the properties table and the
 * spans' comparison.
 */
export function TraceCompareSkeleton() {
  return (
    <div role="status" aria-busy="true" className="flex flex-col gap-5">
      <span className="sr-only">Loading the comparison…</span>
      <div aria-hidden className="flex flex-col gap-5 motion-safe:animate-pulse">
        <div className="overflow-hidden rounded-xl border border-forest-300 bg-forest-600/30">
          <div className="h-10 border-b border-forest-300 bg-base-deep/30" />
          {Array.from({ length: 8 }, (_, index) => (
            <div
              key={index}
              className="grid h-11 grid-cols-3 items-center gap-4 border-b border-forest-300/60 px-4 last:border-b-0"
            >
              <div className="h-2.5 w-24 rounded bg-forest-300/45" />
              <div className="h-2.5 w-32 rounded bg-forest-300/35" />
              <div className="h-2.5 w-32 rounded bg-forest-300/35" />
            </div>
          ))}
        </div>
        <div className="h-64 rounded-xl border border-forest-300 bg-forest-600/30" />
      </div>
    </div>
  );
}
