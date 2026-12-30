import { Page, PageBody } from "@ratel/design-system/page-header";
import { Skeleton, TextPlaceholder } from "@ratel/design-system/states";
import { Suspense } from "react";
import { HarnessResultSkeleton } from "@/components/console/harness/HarnessSkeletons";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { harnessCrumbs } from "@/lib/console/crumbs";
import { HarnessPartActions, HarnessPartBody, HarnessPartName } from "../../harness-parts";

export const metadata = { title: "Harness" };

type HarnessPartPageProps = { params: Promise<{ projectId: string; part: string }> };

/** One part of the agent: what is known about it, and what can make it better. The prompt and the
 * playbook each start their own run. */
export default function HarnessPartPage({ params }: HarnessPartPageProps) {
  return (
    <Page>
      <ConsoleHeader
        title={
          <Suspense fallback={<TextPlaceholder />}>
            {params.then((ids) => (
              <HarnessPartName {...ids} />
            ))}
          </Suspense>
        }
        crumbs={harnessCrumbs()}
        actions={
          <Suspense fallback={<Skeleton className="h-8 w-36" />}>
            {params.then((ids) => (
              <HarnessPartActions {...ids} />
            ))}
          </Suspense>
        }
      />
      <PageBody wide>
        <Suspense fallback={<HarnessResultSkeleton />}>
          {params.then((ids) => (
            <HarnessPartBody {...ids} />
          ))}
        </Suspense>
      </PageBody>
    </Page>
  );
}
