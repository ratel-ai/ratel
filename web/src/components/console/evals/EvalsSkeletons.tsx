import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { Skeleton, TextPlaceholder } from "@ratel/design-system/states";
import { datasetsCrumbs, evalsCrumbs } from "@/lib/console/crumbs";

/**
 * The Evals and Datasets pages while they load (DESIGN.md, Loading): each page's real header, a
 * placeholder only where the eval, run or dataset decides the words, then the body's shape.
 */

/** Under the Evals title. */
export const EVALS_DESCRIPTION = "How each eval scores over its runs.";
/** Under the Datasets title. */
export const DATASETS_DESCRIPTION =
  "The inputs that your evals run: rows that you keep, or a query of your traces.";
/** Under a trial's title. */
export const TRIAL_DESCRIPTION =
  "This run on the left, the pinned baseline on the right: the same row, variant and trial number.";

/** Keys for n placeholders that never move. */
function slots(count: number): string[] {
  return Array.from({ length: count }, (_, n) => `slot-${n}`);
}

function Status() {
  return (
    <span role="status" className="sr-only">
      Loading…
    </span>
  );
}

function Rows({ count }: { count: number }) {
  return (
    <div aria-hidden className="flex flex-col gap-2">
      {slots(count).map((slot) => (
        <Skeleton key={slot} className="h-10 w-full" />
      ))}
    </div>
  );
}

/** Evals: the title, then the chart and the evals. */
export function EvalsListSkeleton() {
  return (
    <Page>
      <Status />
      <PageHeader
        title="Evals"
        description={EVALS_DESCRIPTION}
        actions={<Skeleton className="h-8 w-24" />}
      />
      <PageBody wide>
        <Skeleton className="h-48 w-full" />
        <Rows count={5} />
      </PageBody>
    </Page>
  );
}

/** Datasets: the title, the filter, then the datasets. */
export function DatasetsListSkeleton() {
  return (
    <Page>
      <Status />
      <PageHeader
        title="Datasets"
        description={DATASETS_DESCRIPTION}
        actions={<Skeleton className="h-8 w-28" />}
      />
      <PageBody wide>
        <Skeleton className="h-8 w-64" />
        <Rows count={6} />
      </PageBody>
    </Page>
  );
}

/** One dataset: the crumb to Datasets, its name waiting, then its rows. */
export function DatasetSkeleton() {
  return (
    <Page>
      <Status />
      <PageHeader
        crumbs={datasetsCrumbs()}
        title={<TextPlaceholder className="w-56" />}
        actions={<Skeleton className="h-6 w-16" />}
      />
      <PageBody wide>
        <Rows count={8} />
      </PageBody>
    </Page>
  );
}

/** One eval: the crumb to Evals, its name waiting, then its scorers and runs. */
export function EvalSkeleton() {
  return (
    <Page>
      <Status />
      <PageHeader crumbs={evalsCrumbs()} title={<TextPlaceholder className="w-56" />} />
      <PageBody wide>
        <Skeleton className="h-40 w-full" />
        <Rows count={5} />
      </PageBody>
    </Page>
  );
}

/** One run: Evals and the eval's name above it, its title and sandbox waiting, then its rows. */
export function RunSkeleton() {
  return (
    <Page>
      <Status />
      <PageHeader
        crumbs={[...evalsCrumbs(), { label: <TextPlaceholder className="w-32" /> }]}
        title={<TextPlaceholder className="w-48" />}
        description={<TextPlaceholder className="w-72" />}
      />
      <PageBody wide>
        <Rows count={8} />
      </PageBody>
    </Page>
  );
}

/** One trial beside the baseline: the crumbs to its run, its row's name waiting, two columns. */
export function TrialSkeleton() {
  return (
    <Page>
      <Status />
      <PageHeader
        title={<TextPlaceholder className="w-56" />}
        description={TRIAL_DESCRIPTION}
        crumbs={[
          ...evalsCrumbs(),
          { label: <TextPlaceholder className="w-32" /> },
          { label: "Run" },
        ]}
      />
      <PageBody wide>
        <div aria-hidden className="grid gap-4 lg:grid-cols-2">
          <Skeleton className="h-96 w-full" />
          <Skeleton className="h-96 w-full" />
        </div>
      </PageBody>
    </Page>
  );
}
