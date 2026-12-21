import { Page, PageBody } from "@ratel/design-system/page-header";
import { Skeleton, TextPlaceholder } from "@ratel/design-system/states";
import { Suspense } from "react";
import { RunSkeleton } from "@/components/console/evals/EvalsSkeletons";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { evalsCrumbs } from "@/lib/console/crumbs";
import {
  RunBody,
  RunDescription,
  RunEvalCrumb,
  RunHeaderState,
  RunTitle,
} from "../../../../evals-pages";

export const metadata = { title: "Eval run" };

type RunPageProps = {
  params: Promise<{ projectId: string; evalId: string; runId: string }>;
  searchParams: Promise<{ against?: string | string[] }>;
};

/**
 * One run of an eval: its rows, the output and each scorer, the variants side by side.
 * `?against=<run>` compares it with another run of the eval.
 *
 * Synchronous: the header (the crumb to Evals at once; the eval's crumb, the run's title, its line
 * and its state each in a small Suspense) and the body in its own, so a click shows the header
 * before any read.
 */
export default function RunPage({ params, searchParams }: RunPageProps) {
  const ids = Promise.all([params, searchParams]).then(([route, { against }]) => ({
    ...route,
    against: typeof against === "string" ? against : null,
  }));
  return (
    <Page>
      <ConsoleHeader
        crumbs={[
          ...evalsCrumbs(),
          {
            label: (
              <Suspense fallback={<TextPlaceholder className="w-32" />}>
                {ids.then((run) => (
                  <RunEvalCrumb {...run} />
                ))}
              </Suspense>
            ),
          },
        ]}
        title={
          <Suspense fallback={<TextPlaceholder className="w-48" />}>
            {ids.then((run) => (
              <RunTitle {...run} />
            ))}
          </Suspense>
        }
        description={
          <Suspense fallback={<TextPlaceholder className="w-72" />}>
            {ids.then((run) => (
              <RunDescription {...run} />
            ))}
          </Suspense>
        }
        actions={
          <Suspense fallback={<Skeleton className="h-5 w-20" />}>
            {ids.then((run) => (
              <RunHeaderState {...run} />
            ))}
          </Suspense>
        }
      />
      <PageBody wide>
        <Suspense fallback={<RunSkeleton />}>
          {ids.then((run) => (
            <RunBody {...run} />
          ))}
        </Suspense>
      </PageBody>
    </Page>
  );
}
