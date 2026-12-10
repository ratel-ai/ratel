import { Suspense } from "react";
import { RunSkeleton } from "@/components/console/evals/EvalsSkeletons";
import { runPage } from "../../../../evals-pages";

export const metadata = { title: "Eval run" };

type RunPageProps = {
  params: Promise<{ projectId: string; evalId: string; runId: string }>;
  searchParams: Promise<{ against?: string | string[] }>;
};

/**
 * One run of an eval: its rows, the output and each scorer, the variants side by side.
 * `?against=<run>` compares it with another run of the eval.
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function RunPage(props: RunPageProps) {
  return (
    <Suspense fallback={<RunSkeleton />}>
      <RunPageContent {...props} />
    </Suspense>
  );
}

async function RunPageContent({ params, searchParams }: RunPageProps) {
  const [{ projectId, evalId, runId }, { against }] = await Promise.all([params, searchParams]);
  return runPage(projectId, evalId, runId, typeof against === "string" ? against : null);
}
