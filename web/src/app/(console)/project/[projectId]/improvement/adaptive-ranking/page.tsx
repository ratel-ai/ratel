import { Suspense } from "react";
import { RankingSkeleton } from "@/components/console/adaptive-ranking/RankingSkeleton";
import { RankingView } from "@/components/console/adaptive-ranking/RankingView";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { searchQualityParentCrumbs } from "@/lib/console/crumbs";
import { projectRevamp } from "@/lib/console/scope/project-revamp";
import { dbConfigured } from "@/lib/platform/db/request";
import { loadRanking } from "./data";

export const metadata = { title: "Adaptive ranking" };

type Props = {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/** Synchronous, so the page draws its own skeleton at once while the reading loads. */
export default function AdaptiveRankingPage(props: Props) {
  return (
    <Suspense fallback={<RankingSkeleton />}>
      <AdaptiveRankingContent {...props} />
    </Suspense>
  );
}

async function AdaptiveRankingContent({ params, searchParams }: Props) {
  if (!(await dbConfigured())) {
    return (
      <DatabaseUnavailable title="Adaptive ranking">
        Adaptive ranking becomes available once setup finishes.
      </DatabaseUnavailable>
    );
  }

  const { projectId } = await params;
  // The ranking feature alone, for the graph in `?graph=` or the merged one.
  // What the graph learned is drawn in Intents.
  const requested = (await searchParams).graph;
  const data = await loadRanking({
    projectId,
    graphKey: (Array.isArray(requested) ? requested[0] : requested) ?? null,
    fromPath: false,
  });
  return (
    <RankingView
      title="Adaptive ranking"
      crumbs={searchQualityParentCrumbs(data.projectId, await projectRevamp(data.projectId))}
      choices={data.choices}
      defaultKey={data.defaultKey}
      graph={data.graph}
      intentsHref={data.intentsHref}
      emptyChecklist={data.emptyChecklist}
    />
  );
}
