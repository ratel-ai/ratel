import { Page, PageBody } from "@ratel/design-system/page-header";
import { Skeleton, TextPlaceholder } from "@ratel/design-system/states";
import { Suspense } from "react";
import { EvalSkeleton } from "@/components/console/evals/EvalsSkeletons";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { evalsCrumbs } from "@/lib/console/crumbs";
import { EvalBody, EvalHeaderActions, EvalName } from "../../evals-pages";

export const metadata = { title: "Eval" };

type EvalPageProps = {
  params: Promise<{ projectId: string; evalId: string }>;
};

/**
 * One eval: its definition, how each scorer moved, and its runs.
 *
 * Synchronous: the header (the crumb to Evals at once, the eval's name and its actions each in a
 * small Suspense) and the body in its own, so a click shows the header before any read.
 */
export default function EvalPage({ params }: EvalPageProps) {
  return (
    <Page>
      <ConsoleHeader
        crumbs={evalsCrumbs()}
        title={
          <Suspense fallback={<TextPlaceholder className="w-56" />}>
            {params.then((ids) => (
              <EvalName {...ids} />
            ))}
          </Suspense>
        }
        actions={
          <Suspense fallback={<Skeleton className="h-8 w-40" />}>
            {params.then((ids) => (
              <EvalHeaderActions {...ids} />
            ))}
          </Suspense>
        }
      />
      <PageBody wide>
        <Suspense fallback={<EvalSkeleton />}>
          {params.then((ids) => (
            <EvalBody {...ids} />
          ))}
        </Suspense>
      </PageBody>
    </Page>
  );
}
