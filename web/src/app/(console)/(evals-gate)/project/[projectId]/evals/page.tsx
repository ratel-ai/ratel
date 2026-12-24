import { Suspense } from "react";
import { EvalsListSkeleton } from "@/components/console/evals/EvalsSkeletons";
import { evalsPage } from "../evals-pages";

export const metadata = { title: "Evals" };

type EvalsPageProps = {
  params: Promise<{ projectId: string }>;
};

/**
 * How each eval scores over its runs: the chart, then the evals. `?new=1` opens the
 * dialog of an eval on a sandbox.
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function EvalsPage(props: EvalsPageProps) {
  return (
    <Suspense fallback={<EvalsListSkeleton />}>
      <EvalsPageContent {...props} />
    </Suspense>
  );
}

async function EvalsPageContent({ params }: EvalsPageProps) {
  return evalsPage((await params).projectId);
}
