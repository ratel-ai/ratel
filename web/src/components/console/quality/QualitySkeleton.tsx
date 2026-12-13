import { PageHeader } from "@ratel/design-system/page-header";
import { Skeleton } from "@ratel/design-system/states";
import { catalogCrumbs } from "@/lib/console/crumbs";
import { QUALITY_SOURCES, qualityTabLabel, visibleTabs } from "@/lib/views/quality/model";
import { HeadlinePlaceholder } from "./QualityFrame";
import { QualityTabsSkeleton } from "./QualityTabsSkeleton";

const TABS = visibleTabs(QUALITY_SOURCES).map((tab) => ({ tab, label: qualityTabLabel(tab) }));

/**
 * Search quality while it loads: the page's own header (crumbs, title, the headline's words, the tabs)
 * with placeholders only for the share, its note and the menus, then the list, so nothing moves
 * when the data lands (DESIGN.md, Loading).
 */
export function QualitySkeleton() {
  return (
    <div data-page="v2" role="status" aria-busy="true" className="flex min-h-full flex-col">
      <span className="sr-only">Loading quality…</span>
      <PageHeader
        title="Search quality"
        crumbs={catalogCrumbs()}
        description={<HeadlinePlaceholder />}
        actions={
          <>
            {/* The window menu and the run menu. */}
            <Skeleton className="h-8 w-32" />
            <Skeleton className="h-8 w-36" />
          </>
        }
        tabs={<QualityTabsSkeleton tabs={TABS} />}
      />
      <div aria-hidden className="flex flex-col gap-3 px-6 py-6 lg:px-8">
        <div className="flex items-center gap-2">
          <Skeleton className="h-8 w-64" />
          <Skeleton className="ml-auto h-3 w-24" />
        </div>
        <div>
          <div className="flex h-9 items-center gap-6 border-b border-line px-3">
            <Skeleton className="h-3 w-16" />
            <Skeleton className="ml-auto h-3 w-20" />
            <Skeleton className="h-3 w-24" />
            <Skeleton className="h-3 w-16" />
          </div>
          {Array.from({ length: 8 }, (_, row) => (
            <div key={row} className="flex h-9 items-center gap-6 border-b border-line px-3">
              <Skeleton className="h-3 w-1/3" />
              <Skeleton className="ml-auto h-3 w-28" />
              <Skeleton className="h-3 w-32" />
              <Skeleton className="h-4 w-20" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
