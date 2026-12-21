import { Page, PageBody } from "@ratel/design-system/page-header";
import { Skeleton } from "@ratel/design-system/states";
import { Suspense } from "react";
import {
  NewScorerButton,
  NewScorerProvider,
  ScorerList,
} from "@/components/console/scorers/ScorerList";
import { ScorerPickerProvider } from "@/components/console/scorers/ScorerPickerProvider";
import { ScorersListSkeleton } from "@/components/console/scorers/ScorerSkeleton";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
import { readScorers } from "./reads";

export const metadata = { title: "Scorers" };

type Props = { params: Promise<{ projectId: string }> };

/**
 * The project's scorers.
 *
 * Synchronous: the page draws its header, New scorer in a small Suspense (it waits on the count,
 * against the project's limit), then the list in its own, so a click shows the header at once.
 */
export default function ScorersPage({ params }: Props) {
  return (
    <Page>
      <NewScorerProvider>
        <ConsoleHeader
          title="Scorers"
          actions={
            <Suspense fallback={<Skeleton className="h-8 w-28" />}>
              {params.then(({ projectId }) => (
                <NewScorerAction projectId={projectId} />
              ))}
            </Suspense>
          }
        />
        <PageBody wide>
          <Suspense fallback={<ScorersListSkeleton />}>
            {params.then(({ projectId }) => (
              <ScorersBody projectId={projectId} />
            ))}
          </Suspense>
        </PageBody>
      </NewScorerProvider>
    </Page>
  );
}

async function NewScorerAction({ projectId }: { projectId: string }) {
  const read = await readScorers(projectId);
  if (!read) return null;
  const { data } = read;
  return <NewScorerButton disabled={data.unread || data.count >= data.limit} />;
}

async function ScorersBody({ projectId }: { projectId: string }) {
  const read = await readScorers(projectId);
  if (!read)
    return (
      <DatabaseUnavailableNotice>
        Scorers need a database. Set DATABASE_URL to connect one.
      </DatabaseUnavailableNotice>
    );
  return (
    <ScorerPickerProvider key={read.projectId} projectId={read.projectId} data={read.data}>
      <ScorerList />
    </ScorerPickerProvider>
  );
}
