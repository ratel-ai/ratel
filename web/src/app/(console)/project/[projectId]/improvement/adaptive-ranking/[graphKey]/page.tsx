import { notFound } from "next/navigation";
import { Suspense } from "react";
import { RankingSkeleton } from "@/components/console/adaptive-ranking/RankingSkeleton";
import {
  adaptiveRankingCrumbs,
  RankingView,
} from "@/components/console/adaptive-ranking/RankingView";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { dbConfigured } from "@/lib/platform/db/request";
import { loadRanking } from "../data";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

export const metadata = { title: "Intent graph" };

function decodeGraphKey(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

type Props = { params: Promise<{ projectId: string; graphKey: string }> };

/** Synchronous, so the page draws its own skeleton at once while the reading loads. */
export default function IntentGraphDetailPage(props: Props) {
  return (
    <Suspense fallback={<RankingSkeleton graph />}>
      <IntentGraphDetailContent {...props} />
    </Suspense>
  );
}

async function IntentGraphDetailContent({ params }: Props) {
  if (!(await dbConfigured())) {
    return (
      <DatabaseUnavailable title="Adaptive ranking">
        Adaptive ranking becomes available once setup finishes.
      </DatabaseUnavailable>
    );
  }

  const { projectId, graphKey: rawGraphKey } = await params;
  const graphKey = decodeGraphKey(rawGraphKey);
  if (graphKey === null || graphKey.length === 0) notFound();
  // This graph's ranking alone; its map is in Intents, not here.
  const data = await loadRanking({ projectId, graphKey, fromPath: true });
  return (
    <RankingView
      title={data.graph?.choice.label ?? graphKey}
      crumbs={adaptiveRankingCrumbs(data.projectId)}
      choices={[]}
      defaultKey={data.defaultKey}
      graph={data.graph}
      intentsHref={data.intentsHref}
      emptyChecklist={data.emptyChecklist}
    />
  );
}
