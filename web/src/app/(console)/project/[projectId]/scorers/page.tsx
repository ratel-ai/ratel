import { Suspense } from "react";
import { EntityListSkeleton } from "@/components/console/agents/AgentsSkeletons";
import { ScorerList } from "@/components/console/scorers/ScorerList";
import { ScorerPickerProvider } from "@/components/console/scorers/ScorerPickerProvider";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { loadScorerPicker, UNREAD_SCORERS } from "@/lib/views/scorers/picker";
import { resolveScorersPage } from "./context";
export const metadata = { title: "Scorers" };
type Props = { params: Promise<{ projectId: string }> };
export default function ScorersPage(props: Props) {
  return (
    <Suspense fallback={<EntityListSkeleton title={metadata.title} />}>
      <Scorers {...props} />
    </Suspense>
  );
}
async function Scorers({ params }: Props) {
  const page = await resolveScorersPage((await params).projectId);
  if (!page)
    return (
      <DatabaseUnavailable title="Scorers">
        Scorers need a database. Set DATABASE_URL to connect one.
      </DatabaseUnavailable>
    );

  const { projectId } = page;
  const data = await loadOrFallback({
    operation: "scorers_list",
    distinctId: `project:${projectId}`,
    fallback: UNREAD_SCORERS,
    load: () => loadScorerPicker(projectId),
  });
  return (
    <ScorerPickerProvider key={projectId} projectId={projectId} data={data}>
      <ScorerList />
    </ScorerPickerProvider>
  );
}
