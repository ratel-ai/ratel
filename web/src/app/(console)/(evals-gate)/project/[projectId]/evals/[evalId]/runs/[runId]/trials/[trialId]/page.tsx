import { Suspense } from "react";
import { TrialSkeleton } from "@/components/console/evals/EvalsSkeletons";
import { trialPage } from "../../../../../../evals-pages";

export const metadata = { title: "Eval trial" };

type TrialPageProps = {
  params: Promise<{ projectId: string; evalId: string; runId: string; trialId: string }>;
};

/**
 * One trial next to the baseline trial: output, tools, scorer reasons, trace and session replay.
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function TrialPage(props: TrialPageProps) {
  return (
    <Suspense fallback={<TrialSkeleton />}>
      <TrialPageContent {...props} />
    </Suspense>
  );
}

async function TrialPageContent({ params }: TrialPageProps) {
  const { projectId, evalId, runId, trialId } = await params;
  return trialPage(projectId, evalId, runId, trialId);
}
