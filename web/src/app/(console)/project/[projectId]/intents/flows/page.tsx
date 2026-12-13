import { Suspense } from "react";
import {
  loadTopicExamplesAction,
  requestTopicReadingAction,
} from "@/app/(console)/project/[projectId]/intents/actions";
import { loadIntentsPage } from "@/app/(console)/project/[projectId]/intents/data";
import { FLOWS_DESCRIPTION, FlowsView } from "@/components/console/intents/FlowsView";
import { IntentsSkeleton } from "@/components/console/intents/IntentsSkeleton";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";

export const metadata = { title: "Flows · Intents" };

type FlowsPageProps = { params: Promise<{ projectId: string }> };

/**
 * Intents › Flows: what people ask next, turn by turn.
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function FlowsPage(props: FlowsPageProps) {
  return (
    <Suspense fallback={<IntentsSkeleton title="Flows" description={FLOWS_DESCRIPTION} canvas />}>
      <FlowsPageContent {...props} />
    </Suspense>
  );
}

async function FlowsPageContent({ params }: FlowsPageProps) {
  const { projectId } = await params;
  const data = await loadIntentsPage(projectId);
  if (data.kind === "no-db")
    return (
      <DatabaseUnavailable title="Flows">
        Flows become available once setup finishes.
      </DatabaseUnavailable>
    );
  return (
    <FlowsView
      projectId={data.projectId}
      reading={data.reading}
      loadExamples={loadTopicExamplesAction.bind(null, data.projectId, null)}
      requestReading={requestTopicReadingAction.bind(null, data.projectId)}
    />
  );
}
