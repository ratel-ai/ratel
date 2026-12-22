import { Page, PageBody } from "@ratel/design-system/page-header";
import { Skeleton, TextPlaceholder } from "@ratel/design-system/states";
import { Suspense } from "react";
import { DatasetSkeleton } from "@/components/console/evals/EvalsSkeletons";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { datasetsCrumbs } from "@/lib/console/crumbs";
import {
  DatasetBody,
  DatasetDescription,
  DatasetHeaderActions,
  DatasetName,
} from "../../evals-pages";

export const metadata = { title: "Dataset" };

type DatasetPageProps = {
  params: Promise<{ projectId: string; datasetId: string }>;
};

/**
 * One dataset: its rows, or its query and what it reads now.
 *
 * Synchronous: the header (the crumb to Datasets at once; the dataset's name, its description and
 * its actions each in a small Suspense) and the body in its own, so a click shows the header
 * before any read.
 */
export default function DatasetPage({ params }: DatasetPageProps) {
  return (
    <Page>
      <ConsoleHeader
        crumbs={datasetsCrumbs()}
        title={
          <Suspense fallback={<TextPlaceholder className="w-56" />}>
            {params.then((ids) => (
              <DatasetName {...ids} />
            ))}
          </Suspense>
        }
        description={
          <Suspense fallback={<TextPlaceholder className="w-80" />}>
            {params.then((ids) => (
              <DatasetDescription {...ids} />
            ))}
          </Suspense>
        }
        actions={
          <Suspense fallback={<Skeleton className="h-6 w-16" />}>
            {params.then((ids) => (
              <DatasetHeaderActions {...ids} />
            ))}
          </Suspense>
        }
      />
      <PageBody wide>
        <Suspense fallback={<DatasetSkeleton />}>
          {params.then((ids) => (
            <DatasetBody {...ids} />
          ))}
        </Suspense>
      </PageBody>
    </Page>
  );
}
