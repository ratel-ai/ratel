import { Page, PageBody } from "@ratel/design-system/page-header";
import { Skeleton } from "@ratel/design-system/states";
import { Suspense } from "react";
import {
  DATASETS_DESCRIPTION,
  DatasetsListSkeleton,
} from "@/components/console/evals/EvalsSkeletons";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { DatasetsActions, DatasetsBody } from "../evals-pages";

export const metadata = { title: "Datasets" };

type DatasetsPageProps = { params: Promise<{ projectId: string }> };

/**
 * The datasets of the project, a filter, and "New dataset".
 *
 * Synchronous: the page draws its header, "New dataset" in a small Suspense, then the body in its
 * own, so a click shows the header before any read.
 */
export default function DatasetsPage({ params }: DatasetsPageProps) {
  return (
    <Page>
      <ConsoleHeader
        title="Datasets"
        description={DATASETS_DESCRIPTION}
        actions={
          <Suspense fallback={<Skeleton className="h-8 w-28" />}>
            {params.then(({ projectId }) => (
              <DatasetsActions projectId={projectId} />
            ))}
          </Suspense>
        }
      />
      <PageBody wide>
        <Suspense fallback={<DatasetsListSkeleton />}>
          {params.then(({ projectId }) => (
            <DatasetsBody projectId={projectId} />
          ))}
        </Suspense>
      </PageBody>
    </Page>
  );
}
