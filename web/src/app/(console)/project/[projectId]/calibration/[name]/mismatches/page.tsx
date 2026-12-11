import { notFound } from "next/navigation";
import { Suspense } from "react";
import { MismatchesSkeleton } from "@/components/console/calibration/CalibrationSkeletons";
import { ComparisonBrowser } from "@/components/console/calibration/ComparisonBrowser";
import { DateRangeControl } from "@/components/console/calibration/DateRangeControl";
import { DetailHeader, MISMATCHES_EYEBROW } from "@/components/console/calibration/DetailHeader";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { dbConfigured } from "@/lib/platform/db/request";
import { withStatementTimeout } from "@/lib/platform/db/statement-timeout";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { createCalibrationQueries } from "@/lib/synthesis/experiments/calibration-queries";
import { createCalibrationService } from "@/lib/synthesis/experiments/calibration-service";
import type { RankingCalibrationView } from "@/lib/synthesis/experiments/calibration-types";
import {
  calibrationDetailPath,
  resolveComparisonBrowserView,
  singleSearchParam,
} from "@/lib/synthesis/traces/calibration-view";
import { experimentNameFromPathSegment } from "@/lib/synthesis/traces/experiment-view";
import { resolveTraceListView, type TraceListSearchParams } from "@/lib/synthesis/traces/view";

export const metadata = { title: "Calibration mismatches" };

type CalibrationMismatchesPageProps = {
  params: Promise<{ projectId: string; name: string }>;
  searchParams: Promise<TraceListSearchParams>;
};

/**
 * Owned (ADR-0004): the project comes from the guarded route, a 404 outside the organization.
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function CalibrationMismatchesPage(props: CalibrationMismatchesPageProps) {
  return (
    <Suspense fallback={<MismatchesSkeleton />}>
      <CalibrationMismatchesPageContent {...props} />
    </Suspense>
  );
}

async function CalibrationMismatchesPageContent({
  params,
  searchParams,
}: CalibrationMismatchesPageProps) {
  if (!(await dbConfigured())) notFound();

  const [{ projectId, name: nameSegment }, query] = await Promise.all([params, searchParams]);

  const name = experimentNameFromPathSegment(nameSegment);
  const { project } = await requireProjectScope(projectId);
  const view = resolveTraceListView({ ...query, project: project.slug });
  const comparisonSearch = {
    comparisons: singleSearchParam(query.comparisons),
    comparisonMatch: singleSearchParam(query.comparisonMatch),
    comparisonPage: singleSearchParam(query.comparisonPage),
    comparisonPageSize: singleSearchParam(query.comparisonPageSize),
  };
  const comparisonView = resolveComparisonBrowserView(comparisonSearch);
  const calibration = await loadOrFallback({
    operation: "calibration_mismatches_view",
    distinctId: `project:${project.id}`,
    fallback: null as RankingCalibrationView | null,
    load: () =>
      withStatementTimeout((db) =>
        createCalibrationService(createCalibrationQueries(db)).getRankingCalibration(
          project.id,
          name,
          { since: view.range.since, until: view.range.until },
          {
            selection: comparisonView.selection,
            limit: comparisonView.pageSize,
            offset: comparisonView.offset,
          },
        ),
      ),
  });
  if (!calibration) notFound();

  const boundedView = resolveComparisonBrowserView(
    comparisonSearch,
    calibration.filteredComparisonCount,
  );
  const basePath = `/project/${project.id}/calibration`;
  const rangeSearch = rangeParams(project.slug, view);
  const backHref = `${calibrationDetailPath(basePath, name)}?${rangeSearch.toString()}`;

  return (
    <div className="flex flex-col gap-7">
      <DetailHeader
        back={{ label: <>Back to {name}</>, href: backHref }}
        eyebrow={MISMATCHES_EYEBROW}
        title={name}
        summary={
          <>
            {calibration.mismatchCount.toLocaleString("en-US")} flagged of{" "}
            {calibration.totalComparisonCount.toLocaleString("en-US")} comparisons
          </>
        }
        actions={
          <DateRangeControl
            reach="page"
            preset={view.range.preset}
            from={view.range.from}
            to={view.range.to}
            preserveLiveParams
          />
        }
      />

      <ComparisonBrowser
        key={rangeSearch.toString()}
        initialPage={{
          rows: calibration.comparisons,
          total: calibration.filteredComparisonCount,
        }}
        initialView={boundedView}
        projectId={project.id}
        experimentName={name}
        basePath={basePath}
        rangeSearch={rangeSearch.toString()}
      />
    </div>
  );
}

function rangeParams(
  projectSlug: string,
  view: ReturnType<typeof resolveTraceListView>,
): URLSearchParams {
  const search = new URLSearchParams({
    project: projectSlug,
    range: view.range.preset,
  });
  if (view.range.preset === "custom") {
    search.set("from", view.range.from);
    search.set("to", view.range.to);
  }
  return search;
}
