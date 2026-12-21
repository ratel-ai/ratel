import { Page, PageBody } from "@ratel/design-system/page-header";
import { Skeleton } from "@ratel/design-system/states";
import { Suspense } from "react";
import {
  loadIntentDetailAction,
  loadIntentLeadsAction,
  loadIntentRowsAction,
  loadTopicExamplesAction,
  requestTopicReadingAction,
} from "@/app/(console)/project/[projectId]/intents/actions";
import { firstParam, readIntentsPage } from "@/app/(console)/project/[projectId]/intents/data";
import { IntentsSkeleton } from "@/components/console/intents/IntentsSkeleton";
import {
  INTENTS_TITLE,
  IntentsLegend,
  IntentsReadingStatus,
  TopicsBody,
  TopicsDescription,
} from "@/components/console/intents/TopicsView";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
import { SourcePicker } from "@/components/console/sources/SourcePicker";
import { intentsCrumbs } from "@/lib/console/crumbs";
import { loadPickerSources } from "@/lib/views/sources/load";
import { parseSourceParam, SOURCE_PARAM, sourceParamOf } from "@/lib/views/sources/param";

export const metadata = { title: "All intents · Intents" };

type IntentsPageProps = {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/** The project, and the page's source (FCI-85) as a plain key: null for the whole project. */
type At = { projectId: string; source: string | null };

/**
 * Intents › All intents: what people want from the agent, and how it goes.
 *
 * Synchronous: the header draws at once, the legend without its numbers. The numbers, the source
 * picker and the reading's age wait on the reading in small Suspense boundaries, the list in its
 * own; the reading is read once (`readIntentsPage`).
 */
export default function IntentsPage({ params, searchParams }: IntentsPageProps) {
  const at = Promise.all([params, searchParams]).then(
    ([{ projectId }, search]): At => ({
      projectId,
      source: firstParam(search[SOURCE_PARAM]) ?? null,
    }),
  );
  return (
    <Page>
      <ConsoleHeader
        crumbs={intentsCrumbs()}
        title={INTENTS_TITLE}
        description={
          <Suspense fallback={<IntentsLegend />}>
            {at.then((ids) => (
              <IntentsDescription {...ids} />
            ))}
          </Suspense>
        }
        actions={
          <Suspense fallback={<Skeleton className="h-7 w-40" />}>
            {at.then((ids) => (
              <IntentsActions {...ids} />
            ))}
          </Suspense>
        }
      />
      <Suspense fallback={<IntentsSkeleton />}>
        {at.then((ids) => (
          <IntentsBody {...ids} />
        ))}
      </Suspense>
    </Page>
  );
}

async function IntentsDescription({ projectId, source }: At) {
  const data = await readIntentsPage(projectId, source);
  if (data.kind === "no-db") return <IntentsLegend />;
  return <TopicsDescription projectId={data.projectId} reading={data.reading} />;
}

async function IntentsActions({ projectId, source }: At) {
  const data = await readIntentsPage(projectId, source);
  if (data.kind === "no-db") return null;
  const sources = await loadPickerSources(data.projectId);
  return (
    <>
      <SourcePicker sources={sources} />
      <IntentsReadingStatus projectId={data.projectId} reading={data.reading} />
    </>
  );
}

async function IntentsBody({ projectId, source }: At) {
  const data = await readIntentsPage(projectId, source);
  if (data.kind === "no-db")
    return (
      <PageBody>
        <DatabaseUnavailableNotice>
          Intents become available once setup finishes.
        </DatabaseUnavailableNotice>
      </PageBody>
    );
  // One agent or MCP server of the project (FCI-85); absent, the whole project.
  const sourceParam = sourceParamOf(parseSourceParam(source));
  return (
    <TopicsBody
      reading={data.reading}
      loadExamples={loadTopicExamplesAction.bind(null, data.projectId, sourceParam)}
      loadLeads={loadIntentLeadsAction.bind(null, data.projectId, sourceParam)}
      loadRows={loadIntentRowsAction.bind(null, data.projectId, sourceParam)}
      loadDetail={loadIntentDetailAction.bind(null, data.projectId, sourceParam)}
      requestReading={requestTopicReadingAction.bind(null, data.projectId)}
    />
  );
}
