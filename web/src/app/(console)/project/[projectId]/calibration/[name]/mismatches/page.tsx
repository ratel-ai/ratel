import { Skeleton, TextPlaceholder } from "@ratel/design-system/states";
import { Suspense } from "react";
import { MismatchesSkeleton } from "@/components/console/calibration/CalibrationSkeletons";
import { ComparisonBrowser } from "@/components/console/calibration/ComparisonBrowser";
import { DateRangeControl } from "@/components/console/calibration/DateRangeControl";
import {
  DetailBackLink,
  DetailHeader,
  MISMATCHES_EYEBROW,
} from "@/components/console/calibration/DetailHeader";
import { experimentNameFromPathSegment } from "@/lib/synthesis/traces/experiment-view";
import type { TraceListSearchParams } from "@/lib/synthesis/traces/view";
import { readCalibrationScope, readMismatches, readMismatchesBack } from "../reads";

export const metadata = { title: "Calibration mismatches" };

type CalibrationMismatchesPageProps = {
  params: Promise<{ projectId: string; name: string }>;
  searchParams: Promise<TraceListSearchParams>;
};

type Route = { projectId: string; name: string; query: TraceListSearchParams };

/**
 * One experiment's mismatches, page by page. Owned (ADR-0004): the project comes from the guarded
 * route, a 404 outside the organization; not found without a database or a calibration.
 *
 * Synchronous: the header (the experiment's name from the address at once; the back link's
 * window, the counts and the window control each in a small Suspense) and the body in its own,
 * so a click shows the header before any read.
 */
export default function CalibrationMismatchesPage({
  params,
  searchParams,
}: CalibrationMismatchesPageProps) {
  const route = Promise.all([params, searchParams]).then(
    ([{ projectId, name }, query]): Route => ({ projectId, name, query }),
  );
  return (
    <div className="flex flex-col gap-7">
      <DetailHeader
        back={
          <Suspense
            fallback={
              <DetailBackLink>
                Back to <TextPlaceholder className="w-24" />
              </DetailBackLink>
            }
          >
            {route.then((ids) => (
              <Back {...ids} />
            ))}
          </Suspense>
        }
        eyebrow={MISMATCHES_EYEBROW}
        title={
          <Suspense fallback={<TextPlaceholder className="w-64" />}>
            {params.then(({ name }) => experimentNameFromPathSegment(name))}
          </Suspense>
        }
        summary={
          <Suspense fallback={<TextPlaceholder className="w-48" />}>
            {route.then((ids) => (
              <Counts {...ids} />
            ))}
          </Suspense>
        }
        actions={
          <Suspense fallback={<Skeleton className="h-8 w-40" />}>
            {route.then((ids) => (
              <Window {...ids} />
            ))}
          </Suspense>
        }
      />
      <Suspense fallback={<MismatchesSkeleton />}>
        {route.then((ids) => (
          <Body {...ids} />
        ))}
      </Suspense>
    </div>
  );
}

async function Back({ projectId, name, query }: Route) {
  return (
    <DetailBackLink href={await readMismatchesBack(projectId, name, query)}>
      Back to {experimentNameFromPathSegment(name)}
    </DetailBackLink>
  );
}

async function Counts({ projectId, name, query }: Route) {
  const { calibration } = await readMismatches(projectId, name, query);
  return (
    <>
      {calibration.mismatchCount.toLocaleString("en-US")} flagged of{" "}
      {calibration.totalComparisonCount.toLocaleString("en-US")} comparisons
    </>
  );
}

async function Window({ projectId, query }: Route) {
  const scope = await readCalibrationScope(projectId, query);
  if (!scope) return null;
  return (
    <DateRangeControl
      reach="page"
      preset={scope.view.range.preset}
      from={scope.view.range.from}
      to={scope.view.range.to}
      preserveLiveParams
    />
  );
}

async function Body({ projectId, name, query }: Route) {
  const read = await readMismatches(projectId, name, query);
  const range = read.range.toString();
  return (
    <ComparisonBrowser
      key={range}
      initialPage={{
        rows: read.calibration.comparisons,
        total: read.calibration.filteredComparisonCount,
      }}
      initialView={read.boundedView}
      projectId={read.project.id}
      experimentName={read.name}
      basePath={read.basePath}
      rangeSearch={range}
    />
  );
}
