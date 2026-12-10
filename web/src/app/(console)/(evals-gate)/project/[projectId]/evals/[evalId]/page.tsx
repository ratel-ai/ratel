import { Suspense } from "react";
import { EvalSkeleton } from "@/components/console/evals/EvalsSkeletons";
import { evalPage } from "../../evals-pages";

export const metadata = { title: "Eval" };

type EvalPageProps = {
  params: Promise<{ projectId: string; evalId: string }>;
};

/**
 * One eval: its definition, how each scorer moved, and its runs.
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function EvalPage(props: EvalPageProps) {
  return (
    <Suspense fallback={<EvalSkeleton />}>
      <EvalPageContent {...props} />
    </Suspense>
  );
}

async function EvalPageContent({ params }: EvalPageProps) {
  const { projectId, evalId } = await params;
  return evalPage(projectId, evalId);
}
