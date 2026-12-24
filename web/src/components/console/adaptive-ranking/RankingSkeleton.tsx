import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { Skeleton, TextPlaceholder } from "@ratel/design-system/states";
import { ToolsSkillsTabsSkeleton } from "@/components/console/catalog/ToolsSkillsTabs";
import { catalogCrumbs } from "@/lib/console/crumbs";
import { adaptiveRankingCrumbs, RANKING_DESCRIPTION } from "./RankingView";

/**
 * Adaptive ranking while it loads: the page's own header (nothing in it waits on data, except a
 * graph's name on its own page and the graph picker), then the reading's shape: the answer, its
 * curve and how far it has learned.
 */
export function RankingSkeleton({ graph = false }: { graph?: boolean }) {
  return (
    <Page>
      <span role="status" className="sr-only">
        Loading adaptive ranking…
      </span>
      <PageHeader
        tabs={graph ? undefined : <ToolsSkillsTabsSkeleton active="Adaptive Ranking" />}
        title={graph ? <TextPlaceholder className="w-56" /> : "Tools & Skills"}
        crumbs={graph ? adaptiveRankingCrumbs() : catalogCrumbs()}
        description={RANKING_DESCRIPTION}
        actions={
          <>
            {/* The graph picker and "See the intents". */}
            <Skeleton className="h-8 w-40" />
            <Skeleton className="h-8 w-36" />
          </>
        }
      />
      <PageBody>
        <div aria-hidden className="flex flex-col gap-6">
          <div className="flex flex-col gap-2">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-6 w-80 max-w-full" />
            <Skeleton className="h-4 w-full max-w-3xl" />
          </div>
          <Skeleton className="h-64 w-full rounded-lg" />
        </div>
        <div aria-hidden className="flex flex-col gap-3">
          <Skeleton className="h-4 w-40" />
          <div className="grid gap-4 sm:grid-cols-2">
            {Array.from({ length: 2 }, (_, index) => (
              <div key={index} className="flex flex-col gap-2 rounded-lg border border-line p-4">
                <Skeleton className="h-3 w-20" />
                <Skeleton className="h-7 w-24" />
                <Skeleton className="h-3 w-48" />
              </div>
            ))}
          </div>
        </div>
      </PageBody>
    </Page>
  );
}
