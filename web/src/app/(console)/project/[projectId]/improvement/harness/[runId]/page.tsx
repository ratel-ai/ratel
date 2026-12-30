import { Page, PageBody } from "@ratel/design-system/page-header";
import { Skeleton } from "@ratel/design-system/states";
import { Suspense } from "react";
import { HARNESS_DESCRIPTION } from "@/components/console/harness/copy";
import { HarnessSkeleton } from "@/components/console/harness/HarnessSkeletons";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { fixesCrumbs } from "@/lib/console/crumbs";
import { HarnessActions, HarnessBody } from "../harness-parts";

export const metadata = { title: "Harness run" };

type HarnessRunPageProps = { params: Promise<{ projectId: string; runId: string }> };

/** The Harness page, open on one run. */
export default function HarnessRunPage({ params }: HarnessRunPageProps) {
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
