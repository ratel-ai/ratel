import { Suspense } from "react";
import { DatasetsListSkeleton } from "@/components/console/evals/EvalsSkeletons";
import { datasetsPage } from "../evals-pages";

export const metadata = { title: "Datasets" };

type DatasetsPageProps = { params: Promise<{ projectId: string }> };

/**
 * The datasets of the project, a filter, and "New dataset".
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function DatasetsPage(props: DatasetsPageProps) {
  return (
    <Suspense fallback={<DatasetsListSkeleton />}>
      <DatasetsPageContent {...props} />
    </Suspense>
  );
}

async function DatasetsPageContent({ params }: DatasetsPageProps) {
  return datasetsPage((await params).projectId);
}
