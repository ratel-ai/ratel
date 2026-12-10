import { Suspense } from "react";
import { DatasetSkeleton } from "@/components/console/evals/EvalsSkeletons";
import { datasetPage } from "../../evals-pages";

export const metadata = { title: "Dataset" };

type DatasetPageProps = {
  params: Promise<{ projectId: string; datasetId: string }>;
};

/**
 * One dataset: its rows, or its query and what it reads now.
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function DatasetPage(props: DatasetPageProps) {
  return (
    <Suspense fallback={<DatasetSkeleton />}>
      <DatasetPageContent {...props} />
    </Suspense>
  );
}

async function DatasetPageContent({ params }: DatasetPageProps) {
  const { projectId, datasetId } = await params;
  return datasetPage(projectId, datasetId);
}
