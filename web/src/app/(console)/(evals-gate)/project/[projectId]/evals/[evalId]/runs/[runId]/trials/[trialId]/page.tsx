import { Page, PageBody } from "@ratel/design-system/page-header";
import { TextPlaceholder } from "@ratel/design-system/states";
import { Suspense } from "react";
import { TRIAL_DESCRIPTION, TrialSkeleton } from "@/components/console/evals/EvalsSkeletons";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { evalsCrumbs } from "@/lib/console/crumbs";
import {
  TrialBody,
  TrialEvalCrumb,
  TrialRunCrumb,
  TrialTitle,
} from "../../../../../../evals-pages";

export const metadata = { title: "Eval trial" };

type TrialPageProps = {
  params: Promise<{ projectId: string; evalId: string; runId: string; trialId: string }>;
};

/**
 * One trial next to the baseline trial: output, tools, scorer reasons, trace and session replay.
 *
 * Synchronous: the header (the crumb to Evals and the line at once; the eval's crumb, the run's
 * and the trial's title each in a small Suspense) and the body in its own, so a click shows the
 * header before any read.
 */
export default function TrialPage({ params }: TrialPageProps) {
  return (
    <Page>
      <ConsoleHeader
        title={
          <Suspense fallback={<TextPlaceholder className="w-56" />}>
            {params.then((ids) => (
              <TrialTitle {...ids} />
            ))}
          </Suspense>
        }
        description={TRIAL_DESCRIPTION}
        crumbs={[
          ...evalsCrumbs(),
          {
            label: (
              <Suspense fallback={<TextPlaceholder className="w-32" />}>
                {params.then((ids) => (
                  <TrialEvalCrumb {...ids} />
                ))}
              </Suspense>
            ),
          },
          {
            label: (
              <Suspense fallback="Run">
                {params.then((ids) => (
                  <TrialRunCrumb {...ids} />
                ))}
              </Suspense>
            ),
          },
        ]}
      />
      <PageBody wide>
        <Suspense fallback={<TrialSkeleton />}>
          {params.then((ids) => (
            <TrialBody {...ids} />
          ))}
        </Suspense>
      </PageBody>
    </Page>
  );
}
