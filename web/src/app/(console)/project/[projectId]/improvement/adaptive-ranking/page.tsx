import { Page, PageBody } from "@ratel/design-system/page-header";
import { Suspense } from "react";
import {
  RankingActionsSkeleton,
  RankingSkeleton,
} from "@/components/console/adaptive-ranking/RankingSkeleton";
import {
  RANKING_DESCRIPTION,
  RankingActions,
  RankingBody,
} from "@/components/console/adaptive-ranking/RankingView";
import {
  ToolsSkillsTabs,
  ToolsSkillsTabsSkeleton,
} from "@/components/console/catalog/ToolsSkillsTabs";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
import { catalogCrumbs } from "@/lib/console/crumbs";
import { readRanking } from "./data";

export const metadata = { title: "Adaptive Ranking" };

type SearchParams = Record<string, string | string[] | undefined>;

type Props = {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<SearchParams>;
};

type RankingQuery = { projectId: string; graphKey: string | null };

/** The project and the graph in `?graph=` (absent, the merged one). */
function rankingQuery({ params, searchParams }: Props): Promise<RankingQuery> {
  return Promise.all([params, searchParams]).then(([{ projectId }, search]) => {
    const requested = search.graph;
    return { projectId, graphKey: (Array.isArray(requested) ? requested[0] : requested) ?? null };
  });
}

/**
 * Context › Tools & Skills › Adaptive Ranking: the ranking feature alone, for the graph in
 * `?graph=` or the merged one. What the graph learned is drawn in Intents.
 *
 * Synchronous: the header (its words at once, the tabs and the graph picker each in a small
 * Suspense) and the body in its own, so a click shows the header before any read.
 */
export default function AdaptiveRankingPage(props: Props) {
  return (
    <Page>
      <ConsoleHeader
        tabs={
          <Suspense fallback={<ToolsSkillsTabsSkeleton active="Adaptive Ranking" />}>
            {props.params.then(({ projectId }) => (
              <ToolsSkillsTabs projectId={projectId} />
            ))}
          </Suspense>
        }
        title="Tools & Skills"
        crumbs={catalogCrumbs()}
        description={RANKING_DESCRIPTION}
        actions={
          <Suspense fallback={<RankingActionsSkeleton />}>
            {rankingQuery(props).then((query) => (
              <AdaptiveRankingActions {...query} />
            ))}
          </Suspense>
        }
      />
      <PageBody>
        <Suspense fallback={<RankingSkeleton />}>
          {rankingQuery(props).then((query) => (
            <AdaptiveRankingBody {...query} />
          ))}
        </Suspense>
      </PageBody>
    </Page>
  );
}

async function AdaptiveRankingActions({ projectId, graphKey }: RankingQuery) {
  const data = await readRanking(projectId, graphKey, false);
  return data ? (
    <RankingActions
      choices={data.choices}
      defaultKey={data.defaultKey}
      graph={data.graph}
      intentsHref={data.intentsHref}
    />
  ) : null;
}

async function AdaptiveRankingBody({ projectId, graphKey }: RankingQuery) {
  const data = await readRanking(projectId, graphKey, false);
  if (!data)
    return (
      <DatabaseUnavailableNotice>
        Adaptive ranking becomes available once setup finishes.
      </DatabaseUnavailableNotice>
    );
  return <RankingBody graph={data.graph} emptyChecklist={data.emptyChecklist} />;
}
