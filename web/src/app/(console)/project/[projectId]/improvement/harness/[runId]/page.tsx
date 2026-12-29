import { Page, PageBody } from "@ratel/design-system/page-header";
import { TextPlaceholder } from "@ratel/design-system/states";
import { Suspense } from "react";
import { HarnessRunSkeleton } from "@/components/console/harness/HarnessSkeletons";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { harnessCrumbs } from "@/lib/console/crumbs";
import { HarnessRunBody, HarnessRunName } from "../harness-parts";

export const metadata = { title: "Harness run" };

type HarnessRunPageProps = { params: Promise<{ projectId: string; runId: string }> };

/** One harness run: the four arms side by side, the text that was learned and the changed cases. */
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
        <Suspense fallback={<HarnessRunSkeleton />}>
          {params.then((ids) => (
            <HarnessRunBody {...ids} />
          ))}
        </Suspense>
      </PageBody>
    </Page>
  );
}
