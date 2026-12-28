import { Page, PageBody } from "@ratel/design-system/page-header";
import { Skeleton } from "@ratel/design-system/states";
import { Suspense } from "react";
import {
  loadIntentAsksAction,
  loadIntentDetailAction,
  loadTopicExamplesAction,
  requestTopicReadingAction,
} from "@/app/(console)/project/[projectId]/intents/actions";
import { loadTopicMap, readIntentsPage } from "@/app/(console)/project/[projectId]/intents/data";
import { MapLensDescription } from "@/components/console/intent-map/MapLensDescription";
import { IntentsSkeleton } from "@/components/console/intents/IntentsSkeleton";
import { MAP_DESCRIPTION, MapPageBody } from "@/components/console/intents/MapView";
import { IntentsReadingStatus } from "@/components/console/intents/TopicsView";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
import { intentsCrumbs } from "@/lib/console/crumbs";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { loadTaskSteps, type TaskSteps } from "@/lib/views/intents/map/queries";
import { topicMapModel } from "@/lib/views/intents/topics-map-model";

export const metadata = { title: "Map · Intents" };

type MapPageProps = { params: Promise<{ projectId: string }> };

/**
 * Intents › Map: every intent as a blob holding the tools its asks used, the
 * same as a flow, or the tools as a globe of their tasks. The tasks' steps are
 * a bonus read of their own: when it fails, each tool's main task still gives
 * it a home and nothing is Shared.
 *
 * Synchronous: the header draws at once (its line follows the lens in the address, the map's
 * until it is read); the reading's age waits on the reading in a small Suspense, the map in its
 * own, and the reading is read once (`readIntentsPage`).
 */
export default function MapPage({ params }: MapPageProps) {
  return (
    <Page>
      <ConsoleHeader
        crumbs={intentsCrumbs()}
        title="Map"
        description={
          <Suspense fallback={MAP_DESCRIPTION}>
            <MapLensDescription />
          </Suspense>
        }
        actions={
          <Suspense fallback={<Skeleton className="h-4 w-40" />}>
            {params.then(({ projectId }) => (
              <MapStatus projectId={projectId} />
            ))}
          </Suspense>
        }
      />
      <Suspense fallback={<IntentsSkeleton canvas label="map" />}>
        {params.then(({ projectId }) => (
          <MapBody projectId={projectId} />
        ))}
      </Suspense>
    </Page>
  );
}

async function MapStatus({ projectId }: { projectId: string }) {
  const data = await readIntentsPage(projectId, null);
  if (data.kind === "no-db") return null;
  return <IntentsReadingStatus projectId={data.projectId} reading={data.reading} />;
}

async function MapBody({ projectId }: { projectId: string }) {
  const data = await readIntentsPage(projectId, null);
  if (data.kind === "no-db")
    return (
      <PageBody>
        <DatabaseUnavailableNotice>
          The map becomes available once setup finishes.
        </DatabaseUnavailableNotice>
      </PageBody>
    );
  const reading = data.reading;
  const loaded =
    reading.status === "ready" && reading.view.topics.length > 0
      ? await loadTopicMap(data.projectId, reading)
      : null;
  const tasks = loaded
    ? await loadOrFallback<TaskSteps[]>({
        operation: "intent_map_task_steps",
        distinctId: `project:${data.projectId}`,
        fallback: [],
        load: () => loadTaskSteps(data.projectId),
      })
    : [];
  const map =
    loaded && reading.status === "ready"
      ? { model: topicMapModel(reading.view, reading.tools, tasks), steps: loaded.steps }
      : null;
  return (
    <MapPageBody
      projectId={data.projectId}
      reading={reading}
      map={map}
      loadExamples={loadTopicExamplesAction.bind(null, data.projectId, null)}
      loadDetail={loadIntentDetailAction.bind(null, data.projectId, null)}
      loadAsks={loadIntentAsksAction.bind(null, data.projectId)}
      requestReading={requestTopicReadingAction.bind(null, data.projectId)}
    />
  );
}
