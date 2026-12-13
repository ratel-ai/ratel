import { Suspense } from "react";
import {
  loadIntentDetailAction,
  loadIntentLeadsAction,
  loadIntentRowsAction,
  loadTopicExamplesAction,
  requestTopicReadingAction,
} from "@/app/(console)/project/[projectId]/intents/actions";
import { loadIntentsPage } from "@/app/(console)/project/[projectId]/intents/data";
import { IntentsSkeleton } from "@/components/console/intents/IntentsSkeleton";
import { INTENTS_TITLE, IntentsLegend, TopicsView } from "@/components/console/intents/TopicsView";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { SourcePicker } from "@/components/console/sources/SourcePicker";
import { loadPickerSources } from "@/lib/views/sources/load";
import { parseSourceParam, SOURCE_PARAM, sourceParamOf } from "@/lib/views/sources/param";

export const metadata = { title: "All intents · Intents" };

type IntentsPageProps = {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/**
 * Intents › All intents: what people want from the agent, and how it goes.
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function IntentsPage(props: IntentsPageProps) {
  return (
    <Suspense fallback={<IntentsSkeleton title={INTENTS_TITLE} description={<IntentsLegend />} />}>
      <IntentsPageContent {...props} />
    </Suspense>
  );
}

async function IntentsPageContent({ params, searchParams }: IntentsPageProps) {
  const { projectId } = await params;
  // One agent or MCP server of the project (FCI-85); absent, the whole project.
  const source = parseSourceParam((await searchParams)[SOURCE_PARAM]);
  const sourceParam = sourceParamOf(source);
  const data = await loadIntentsPage(projectId, source);
  if (data.kind === "no-db")
    return (
      <DatabaseUnavailable title="All intents">
        Intents become available once setup finishes.
      </DatabaseUnavailable>
    );
  const sources = await loadPickerSources(data.projectId);
  return (
    <TopicsView
      projectId={data.projectId}
      reading={data.reading}
      sourcePicker={<SourcePicker sources={sources} />}
      loadExamples={loadTopicExamplesAction.bind(null, data.projectId, sourceParam)}
      loadLeads={loadIntentLeadsAction.bind(null, data.projectId, sourceParam)}
      loadRows={loadIntentRowsAction.bind(null, data.projectId, sourceParam)}
      loadDetail={loadIntentDetailAction.bind(null, data.projectId, sourceParam)}
      requestReading={requestTopicReadingAction.bind(null, data.projectId)}
    />
  );
}
