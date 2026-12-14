import { cn } from "@ratel/design-system/cn";
import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { Skeleton, TextPlaceholder } from "@ratel/design-system/states";
import { TabNavSkeleton } from "@ratel/design-system/tabs";
import { tracesCrumbs } from "@/lib/console/crumbs";
import { TURN_NOUN } from "@/lib/synthesis/traces/v2/run-noun";
import { TRACE_TAB_LABELS } from "./trace-tabs";

/**
 * Loading for the v2 Traces pages (DESIGN.md, Loading): the final layout's
 * frame, rows and columns, so nothing shifts when the data lands. Each header
 * is the page's real one, with a placeholder only where data decides the
 * words. Server markup only, so a page's Suspense fallback can show it instantly.
 */

/** The Traces frame's title and tabs (RC-503: Sessions first, then Turns), shared with TracesHeader. */
export const TRACES_TITLE = "Traces";
/**
 * The Traces header's type, as in the design (RTL-25): the title at -0.01em and a description in
 * the UI size and subtle tone. Scoped to this page; the shared PageHeader keeps its defaults.
 */
export const TRACES_HEADER_CLASS =
  "[&_h1]:tracking-[-0.01em] [&>p]:-mt-1.5 [&>p]:text-ui [&>p]:text-fg-subtle";
export const TRACES_TABS = ["sessions", "turns", "spans", "logs"] as const;
export type TracesTab = (typeof TRACES_TABS)[number];
export const TRACES_TAB_LABELS: Record<TracesTab, string> = {
  sessions: "Sessions",
  turns: TURN_NOUN.many,
  spans: "Spans",
  logs: "Logs",
};

/**
 * Sessions and Turns: the shared Traces layout (RTL-25): header and tabs, the summary card (time
 * control and numbers left of the chart), the filter row, then the table's rows.
 */
export function RunsSkeleton({
  className,
  tab = "sessions",
}: {
  className?: string;
  tab?: Extract<TracesTab, "sessions" | "turns">;
}) {
  return (
    <TabFrameSkeleton
      className={className}
      tab={tab}
      columns={["w-20", "flex-1", "w-24", "w-16", "w-40", "w-14", "w-14"]}
    />
  );
}

/** Spans and Logs: the same layout as Sessions and Turns, with the list's columns. */
export function ListSkeleton({
  className,
  tab,
}: {
  className?: string;
  tab: Extract<TracesTab, "spans" | "logs">;
}) {
  return (
    <TabFrameSkeleton
      className={className}
      tab={tab}
      columns={["w-20", "flex-1", "w-24", "w-20", "w-14", "w-14"]}
    />
  );
}

function TabFrameSkeleton({
  className,
  tab,
  columns,
}: {
  className?: string;
  tab: TracesTab;
  columns: readonly string[];
}) {
  return (
    <Page className={className}>
      <span role="status" className="sr-only">
        Loading traces…
      </span>
      <TracesHeaderSkeleton tab={tab} />
      <PageBody wide className="gap-4">
        <div className="flex flex-col gap-4 rounded-lg border border-line bg-raised p-4 lg:min-h-36 lg:flex-row lg:items-stretch lg:gap-10">
          <div className="flex shrink-0 flex-col justify-between gap-4">
            <Skeleton className="h-7 w-48" />
            <div className="flex gap-7">
              {Array.from({ length: 4 }, (_, index) => (
                <div key={index} className="flex flex-col gap-2">
                  <Skeleton className="h-3 w-16" />
                  <Skeleton className="h-7 w-14" />
                </div>
              ))}
            </div>
          </div>
          <Skeleton className="h-20 min-w-60 flex-1 self-end" />
        </div>
        <div className="flex items-center gap-2">
          <Skeleton className="h-8 w-28" />
          <Skeleton className="h-7 w-20" />
        </div>
        <TableSkeleton columns={columns} />
      </PageBody>
    </Page>
  );
}

/**
 * One run in full: TraceView's header (its crumb is always Traces; the title,
 * the start time and the buttons wait on the run), key numbers, the fixed
 * tabs, then the timeline beside the inspector.
 */
export function TraceSkeleton({ className }: { className?: string }) {
  return (
    <Page className={className}>
      <PageHeader
        crumbs={tracesCrumbs()}
        title={<TextPlaceholder className="w-64" />}
        description={
          <>
            Started <TextPlaceholder className="w-40" />
          </>
        }
        actions={
          <>
            <Skeleton className="size-7" />
            <Skeleton className="h-7 w-20" />
          </>
        }
      />
      <PageBody wide className="gap-6">
        <div className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-line bg-line bg-clip-padding lg:grid-cols-5">
          {Array.from({ length: 5 }, (_, index) => (
            <div key={index} className="flex flex-col gap-2 bg-app p-4">
              <Skeleton className="h-3 w-16" />
              <Skeleton className="h-7 w-20" />
            </div>
          ))}
        </div>
        <TabNavSkeleton label="Trace sections" labels={TRACE_TAB_LABELS} />
        <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
          <div className="flex flex-col rounded-lg border border-line bg-raised">
            {Array.from({ length: 10 }, (_, index) => (
              <div
                key={index}
                className="flex h-8 items-center gap-3 border-b border-line px-3 last:border-b-0"
              >
                <span
                  className="flex w-[38%] shrink-0"
                  style={{ paddingLeft: Math.min(index, 4) * 14 }}
                >
                  <Skeleton className="h-3 w-40" />
                </span>
                <span className="flex flex-1" style={{ paddingLeft: `${(index * 7) % 40}%` }}>
                  <Skeleton className="h-1.5 w-1/3" />
                </span>
                <Skeleton className="h-3 w-10" />
              </div>
            ))}
          </div>
          <Skeleton className="h-64 w-full rounded-lg" />
        </div>
      </PageBody>
    </Page>
  );
}

/**
 * TracesHeader before the page has read its window: the real title and tabs,
 * the current one selected, and the places of the time range picker and Explore (RTL-25).
 */
function TracesHeaderSkeleton({ tab }: { tab: TracesTab }) {
  return (
    <PageHeader
      title={TRACES_TITLE}
      className={TRACES_HEADER_CLASS}
      actions={
        <>
          <Skeleton className="h-7 w-44" />
          <Skeleton className="h-7 w-20" />
        </>
      }
      tabs={
        <TabNavSkeleton
          label="Traces sections"
          labels={TRACES_TABS.map((key) => TRACES_TAB_LABELS[key])}
          active={TRACES_TABS.indexOf(tab)}
        />
      }
    />
  );
}

function TableSkeleton({ columns }: { columns: readonly string[] }) {
  return (
    <div className="flex flex-col" aria-hidden>
      <div className="flex h-9 items-center gap-6 border-b border-line px-3">
        {columns.map((width, index) => (
          <Skeleton key={index} className={cn("h-3", width === "flex-1" ? "w-16" : width)} />
        ))}
      </div>
      {Array.from({ length: 10 }, (_, row) => (
        <div key={row} className="flex h-9 items-center gap-6 border-b border-line px-3">
          {columns.map((width, index) => (
            <Skeleton key={index} className={cn("h-3", width)} />
          ))}
        </div>
      ))}
    </div>
  );
}

/**
 * One turn, call by call (TurnDetailView): its real eyebrow and navigation, the title and the
 * numbers waiting on the turn, then the conversation's rows.
 */
export function TurnSkeleton() {
  return (
    <div role="status" aria-busy="true" className="mx-auto flex w-full max-w-4xl flex-col gap-6">
      <span className="sr-only">Loading turn…</span>
      <header className="pixel-header flex flex-wrap items-end justify-between gap-4 border-b border-forest-300 pb-6">
        <div className="min-w-0">
          <div className="eyebrow">Traces · Turn</div>
          <h1 className="mt-1 font-display text-2xl font-bold tracking-tight text-cream">
            <TextPlaceholder className="w-72" />
          </h1>
          <p className="mt-2 text-sm text-warm-muted">
            <TextPlaceholder className="w-56" />
          </p>
          <p className="mt-1 text-[12px] text-warm-muted">
            Session <TextPlaceholder className="w-40" />
          </p>
        </div>
        <div aria-hidden className="flex items-center gap-2">
          <Skeleton className="h-7 w-28" />
          <Skeleton className="h-7 w-24" />
        </div>
      </header>
      <div aria-hidden className="flex flex-col gap-3">
        {Array.from({ length: 6 }, (_, index) => (
          <Skeleton key={index} className="h-14 w-full" />
        ))}
      </div>
    </div>
  );
}
