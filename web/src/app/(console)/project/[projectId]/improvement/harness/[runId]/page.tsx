import { Page, PageBody } from "@ratel/design-system/page-header";
import { TextPlaceholder } from "@ratel/design-system/states";
import { Suspense } from "react";
import { HarnessResultSkeleton } from "@/components/console/harness/HarnessSkeletons";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { harnessCrumbs } from "@/lib/console/crumbs";
import { HarnessRunBody, HarnessRunName } from "../harness-parts";

export const metadata = { title: "Harness run" };

type HarnessRunPageProps = { params: Promise<{ projectId: string; runId: string }> };

/** One harness run: what it gained, what to ship, and how the test ran. */
export default function HarnessRunPage({ params }: HarnessRunPageProps) {
  return (
    <Page>
      <ConsoleHeader
        title={
          <Suspense fallback={<TextPlaceholder />}>
            {params.then((ids) => (
              <HarnessRunName {...ids} />
            ))}
          </Suspense>
        }
        crumbs={harnessCrumbs()}
      />
      <PageBody wide>
        <Suspense fallback={<HarnessResultSkeleton />}>
          {params.then((ids) => (
            <HarnessRunBody {...ids} />
          ))}
        </Suspense>
      </PageBody>
    </Page>
  );
}
