import { Suspense } from "react";
import { EvalsListSkeleton } from "@/components/console/evals/EvalsSkeletons";
import { evalsPage } from "../evals-pages";

export const metadata = { title: "Evals" };

type EvalsPageProps = {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<{ new?: string | string[] }>;
};

/**
 * How each eval scores over its runs: the chart, then the evals. `?new=1` opens "New eval".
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

async function EvalsPageContent({ params, searchParams }: EvalsPageProps) {
  const [{ projectId }, query] = await Promise.all([params, searchParams]);
  return evalsPage(projectId, query.new === "1");
}
