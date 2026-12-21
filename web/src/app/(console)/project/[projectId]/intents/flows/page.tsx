import { Page, PageBody } from "@ratel/design-system/page-header";
import { Skeleton } from "@ratel/design-system/states";
import { Suspense } from "react";
import {
  loadTopicExamplesAction,
  requestTopicReadingAction,
} from "@/app/(console)/project/[projectId]/intents/actions";
import { readIntentsPage } from "@/app/(console)/project/[projectId]/intents/data";
import { FLOWS_DESCRIPTION, FlowsPageBody } from "@/components/console/intents/FlowsView";
import { IntentsSkeleton } from "@/components/console/intents/IntentsSkeleton";
import { IntentsReadingStatus } from "@/components/console/intents/TopicsView";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
import { intentsCrumbs } from "@/lib/console/crumbs";

export const metadata = { title: "Flows · Intents" };

type FlowsPageProps = { params: Promise<{ projectId: string }> };

/**
 * Intents › Flows: what people ask next, turn by turn.
 *
 * Synchronous: the header draws at once; the reading's age waits on the reading in a small
 * Suspense, the flows in their own, and the reading is read once (`readIntentsPage`).
 */
export default function FlowsPage({ params }: FlowsPageProps) {
  return (
    <Page>
      <ConsoleHeader
        crumbs={intentsCrumbs()}
        title="Flows"
        description={FLOWS_DESCRIPTION}
        actions={
          <Suspense fallback={<Skeleton className="h-4 w-40" />}>
            {params.then(({ projectId }) => (
              <FlowsStatus projectId={projectId} />
            ))}
          </Suspense>
        }
      />
      <Suspense fallback={<IntentsSkeleton canvas label="flows" />}>
        {params.then(({ projectId }) => (
          <FlowsBody projectId={projectId} />
        ))}
      </Suspense>
    </Page>
  );
}

async function FlowsStatus({ projectId }: { projectId: string }) {
  const data = await readIntentsPage(projectId, null);
  if (data.kind === "no-db") return null;
  return <IntentsReadingStatus projectId={data.projectId} reading={data.reading} />;
}

async function FlowsBody({ projectId }: { projectId: string }) {
  const data = await readIntentsPage(projectId, null);
  if (data.kind === "no-db")
    return (
      <PageBody>
        <DatabaseUnavailableNotice>
          Flows become available once setup finishes.
        </DatabaseUnavailableNotice>
      </PageBody>
    );
  return (
    <FlowsPageBody
      projectId={data.projectId}
      reading={data.reading}
      loadExamples={loadTopicExamplesAction.bind(null, data.projectId, null)}
      requestReading={requestTopicReadingAction.bind(null, data.projectId)}
    />
  );
}
