import { Page, PageBody } from "@ratel/design-system/page-header";
import { Skeleton } from "@ratel/design-system/states";
import { Suspense } from "react";
import { HARNESS_DESCRIPTION } from "@/components/console/harness/copy";
import { HarnessSkeleton } from "@/components/console/harness/HarnessSkeletons";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { fixesCrumbs } from "@/lib/console/crumbs";
import { HarnessActions, HarnessBody } from "./harness-parts";

export const metadata = { title: "Harness" };

/**
 * Improvements › Harness: the system prompt and the playbook that Ratel trained, what each one
 * gained, the proof and the text to copy. It opens the part that waits for a person. Not found
 * unless `harness` (`FF_HARNESS`) is on for the project.
 */
export default function HarnessPage({ params }: { params: Promise<{ projectId: string }> }) {
  return (
    <Page>
      <ConsoleHeader
        title="Harness"
        crumbs={fixesCrumbs()}
        description={HARNESS_DESCRIPTION}
        actions={
          <Suspense fallback={<Skeleton className="h-8 w-24" />}>
            <HarnessActions params={params} />
          </Suspense>
        }
      />
      <PageBody wide>
        <Suspense fallback={<HarnessSkeleton />}>
          <HarnessBody params={params} />
        </Suspense>
      </PageBody>
    </Page>
  );
}
