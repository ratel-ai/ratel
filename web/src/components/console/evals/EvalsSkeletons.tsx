import { Skeleton } from "@ratel/design-system/states";

/**
 * The Evals and Datasets pages' bodies while they load (DESIGN.md, Loading): the body's shape. Each
 * page draws its real header itself, outside its Suspense, so a skeleton never draws one.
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

/** Evals' body: the chart and the evals. */
export function EvalsListSkeleton() {
  return (
    <>
      <Status />
      <Skeleton className="h-48 w-full" />
      <Rows count={5} />
    </>
  );
}

/** Datasets' body: the filter, then the datasets. */
export function DatasetsListSkeleton() {
  return (
    <>
      <Status />
      <Skeleton className="h-8 w-64" />
      <Rows count={6} />
    </>
  );
}

/** One dataset's body: who uses it, then its rows. */
export function DatasetSkeleton() {
  return (
    <>
      <Status />
      <Skeleton className="h-4 w-48" />
      <Rows count={8} />
    </>
  );
}

/** One eval's body: what it runs, its scorers over its runs, then the runs. */
export function EvalSkeleton() {
  return (
    <>
      <Status />
      <Skeleton className="h-16 w-full" />
      <Skeleton className="h-40 w-full" />
      <Rows count={5} />
    </>
  );
}

/** The body of an MCP server: its setup or its evals, then its tools. */
export function ServerSkeleton() {
  return (
    <>
      <Status />
      <Skeleton className="h-64 w-full" />
      <Rows count={4} />
    </>
  );
}

/** One run's body: its counts, its cost and time, then its rows. */
export function RunSkeleton() {
  return (
    <>
      <Status />
      <div aria-hidden className="contents">
        <Skeleton className="h-20 w-full" />
        <Skeleton className="h-20 w-full" />
      </div>
      <Rows count={8} />
    </>
  );
}

/** One trial beside the baseline: two columns. */
export function TrialSkeleton() {
  return (
    <>
      <Status />
      <div aria-hidden className="grid gap-4 lg:grid-cols-2">
        <Skeleton className="h-96 w-full" />
        <Skeleton className="h-96 w-full" />
      </div>
    </>
  );
}
