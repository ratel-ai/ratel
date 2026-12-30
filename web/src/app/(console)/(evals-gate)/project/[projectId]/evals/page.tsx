import { Page, PageBody } from "@ratel/design-system/page-header";
import { Skeleton } from "@ratel/design-system/states";
import { Suspense } from "react";
import { EVALS_DESCRIPTION, EvalsListSkeleton } from "@/components/console/evals/EvalsSkeletons";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { EvalsActions, EvalsBody } from "../evals-pages";

export const metadata = { title: "Evals" };

type EvalsPageProps = {
  params: Promise<{ projectId: string }>;
};

/**
 * How each eval scores over its runs: the chart, then the evals. `?new=1` opens the
 * dialog of an eval on a sandbox.
 *
 * Synchronous: the page draws its header, "New eval" in a small Suspense, then the body in its
 * own, so a click shows the header before any read.
 */
export default function EvalsPage({ params }: EvalsPageProps) {
  return (
    <Page>
      <ConsoleHeader
        title="Evals"
        description={EVALS_DESCRIPTION}
        actions={
          <Suspense fallback={<Skeleton className="h-8 w-24" />}>
            {params.then(({ projectId }) => (
              <EvalsActions projectId={projectId} />
            ))}
          </Suspense>
        }
      />
      <PageBody wide>
        <Suspense fallback={<EvalsListSkeleton />}>
          {params.then(({ projectId }) => (
            <EvalsBody projectId={projectId} />
          ))}
        </Suspense>
      </PageBody>
    </Page>
  );
}
