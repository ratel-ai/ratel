import { Page, PageBody } from "@ratel/design-system/page-header";
import { Skeleton } from "@ratel/design-system/states";
import { Suspense } from "react";
import { HARNESS_DESCRIPTION } from "@/components/console/harness/copy";
import { HarnessMapSkeleton } from "@/components/console/harness/HarnessSkeletons";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { fixesCrumbs } from "@/lib/console/crumbs";
import { HarnessActions, HarnessHistory, HarnessMapBody } from "./harness-parts";

export const metadata = { title: "Harness" };

type HarnessPageProps = { params: Promise<{ projectId: string }> };

/**
 * Improvements › Harness: the agent as a map of its parts with the suggestions on each, "Start a
 * run", and the earlier runs under it. Not found unless
 * `harness` (`FF_HARNESS`) is on for the project.
 *
 * Synchronous: the page draws its header, then the action and the body each in a Suspense.
 */
export default function HarnessPage({ params }: HarnessPageProps) {
  return (
    <Page>
      <ConsoleHeader
        title="Harness"
        crumbs={fixesCrumbs()}
        description={HARNESS_DESCRIPTION}
        actions={
          <Suspense fallback={<Skeleton className="h-8 w-24" />}>
            {params.then(({ projectId }) => (
              <HarnessActions projectId={projectId} />
            ))}
          </Suspense>
        }
      />
      <PageBody wide>
        <Suspense fallback={<HarnessMapSkeleton />}>
          {params.then(({ projectId }) => (
            <HarnessMapBody projectId={projectId} />
          ))}
        </Suspense>
        <Suspense fallback={<Skeleton className="h-8 w-24" />}>
          {params.then(({ projectId }) => (
            <HarnessHistory projectId={projectId} />
          ))}
        </Suspense>
      </PageBody>
    </Page>
  );
}
