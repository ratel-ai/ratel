import { Page, PageBody } from "@ratel/design-system/page-header";
import { TextPlaceholder } from "@ratel/design-system/states";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import {
  RankingActionsSkeleton,
  RankingSkeleton,
} from "@/components/console/adaptive-ranking/RankingSkeleton";
import {
  adaptiveRankingCrumbs,
  RANKING_DESCRIPTION,
  RankingActions,
  RankingBody,
} from "@/components/console/adaptive-ranking/RankingView";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
import { readRanking } from "../data";

export const metadata = { title: "Intent graph" };

function decodeGraphKey(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

type Props = { params: Promise<{ projectId: string; graphKey: string }> };

type GraphIds = { projectId: string; graphKey: string };

/** The project and the graph the path names; not found for a key that is no key. */
function graphIds(params: Props["params"]): Promise<GraphIds> {
  return params.then(({ projectId, graphKey: raw }) => {
    const graphKey = decodeGraphKey(raw);
    if (graphKey === null || graphKey.length === 0) notFound();
    return { projectId, graphKey };
  });
}

/**
 * One graph's ranking alone; its map is in Intents, not here.
 *
 * Synchronous: the header (the crumbs and the one line at once, the graph's name and its actions
 * each in a small Suspense) and the body in its own, so a click shows the header before any read.
 */
export default function IntentGraphDetailPage({ params }: Props) {
  return (
    <Page>
      <ConsoleHeader
        title={
          <Suspense fallback={<TextPlaceholder className="w-56" />}>
            {graphIds(params).then((ids) => (
              <GraphName {...ids} />
            ))}
          </Suspense>
        }
        crumbs={adaptiveRankingCrumbs()}
        description={RANKING_DESCRIPTION}
        actions={
          <Suspense fallback={<RankingActionsSkeleton />}>
            {graphIds(params).then((ids) => (
              <GraphActions {...ids} />
            ))}
          </Suspense>
        }
      />
      <PageBody>
        <Suspense fallback={<RankingSkeleton />}>
          {graphIds(params).then((ids) => (
            <GraphBody {...ids} />
          ))}
        </Suspense>
      </PageBody>
    </Page>
  );
}

async function GraphName({ projectId, graphKey }: GraphIds) {
  const data = await readRanking(projectId, graphKey, true);
  return data?.graph?.choice.label ?? (data ? graphKey : "Adaptive ranking");
}

async function GraphActions({ projectId, graphKey }: GraphIds) {
  const data = await readRanking(projectId, graphKey, true);
  return data ? (
    <RankingActions
      choices={[]}
      defaultKey={data.defaultKey}
      graph={data.graph}
      intentsHref={data.intentsHref}
    />
  ) : null;
}

async function GraphBody({ projectId, graphKey }: GraphIds) {
  const data = await readRanking(projectId, graphKey, true);
  if (!data)
    return (
      <DatabaseUnavailableNotice>
        Adaptive ranking becomes available once setup finishes.
      </DatabaseUnavailableNotice>
    );
  return <RankingBody graph={data.graph} emptyChecklist={data.emptyChecklist} />;
}
