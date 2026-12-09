import { Suspense } from "react";
import ExperimentDetailContent from "@/app/(console)/project/[projectId]/calibration/[name]/content";
import { RankingCalibrationContent } from "@/app/(console)/project/[projectId]/calibration/[name]/ranking-content";
import { CalibrationDetailSkeleton } from "@/components/console/calibration/CalibrationSkeletons";
import { ExperimentSource } from "@/components/console/lineage/ExperimentSource";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { dbConfigured } from "@/lib/platform/db/request";
import { withStatementTimeout } from "@/lib/platform/db/statement-timeout";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { createCalibrationQueries } from "@/lib/synthesis/experiments/calibration-queries";
import { createCalibrationService } from "@/lib/synthesis/experiments/calibration-service";
import type {
  ExperimentCalibrationSummary,
  RankingCalibrationView,
} from "@/lib/synthesis/experiments/calibration-types";
import type { ExperimentKind } from "@/lib/synthesis/experiments/ranking";
import { singleSearchParam } from "@/lib/synthesis/traces/calibration-view";
import { experimentNameFromPathSegment } from "@/lib/synthesis/traces/experiment-view";
import { resolveTraceListView, type TraceListSearchParams } from "@/lib/synthesis/traces/view";

export const metadata = { title: "Calibration comparison" };

type ScopedCalibrationDetailPageProps = {
  params: Promise<{ projectId: string; name: string }>;
  searchParams: Promise<TraceListSearchParams>;
};

/**
 * Owned (ADR-0004): the project comes from the guarded route, a 404 outside the organization.
 * The ranking view links the printable report.
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function ScopedCalibrationDetailPage(props: ScopedCalibrationDetailPageProps) {
  return (
    <Suspense fallback={<CalibrationDetailSkeleton />}>
      <ScopedCalibrationDetailPageContent {...props} />
    </Suspense>
  );
}

async function ScopedCalibrationDetailPageContent({
  params,
  searchParams,
}: ScopedCalibrationDetailPageProps) {
  const [{ projectId, name: nameSegment }, query] = await Promise.all([params, searchParams]);
  const genericDetail = (
    <ExperimentDetailContent
      projectId={projectId}
      params={Promise.resolve({ name: nameSegment })}
      searchParams={Promise.resolve(query)}
      surface="calibration"
    />
  );
  if (!(await dbConfigured())) return genericDetail;

  const name = experimentNameFromPathSegment(nameSegment);
  const { project } = await requireProjectScope(projectId);
  const view = resolveTraceListView({ ...query, project: project.slug });
  const window = { since: view.range.since, until: view.range.until };

  // Where the experiment came from (RC-45).
  const lineage = <ExperimentSource projectId={project.id} name={name} />;
  const kind = await resolveKind(query, project.id, name, window);
  if (kind !== "ranking-shadow")
    return (
      <>
        {lineage}
        {genericDetail}
      </>
    );

  const calibration = await loadOrFallback({
    operation: "calibration_ranking_view",
    distinctId: `project:${project.id}`,
    fallback: null as RankingCalibrationView | null,
    load: () =>
      withStatementTimeout((db) =>
        createCalibrationService(createCalibrationQueries(db)).getRankingCalibration(
          project.id,
          name,
          window,
          { limit: 1 },
        ),
      ),
  });
  if (!calibration)
    return (
      <>
        {lineage}
        {genericDetail}
      </>
    );

  return (
    <>
      {lineage}
      <RankingCalibrationContent
        calibration={calibration}
        experimentName={name}
        basePath={`/project/${project.id}/calibration`}
        projectId={project.id}
        projectSlug={project.slug}
        view={view}
      />
    </>
  );
}

/** `?view=` overrides detection so either layout stays reachable. */
async function resolveKind(
  query: TraceListSearchParams,
  projectId: string,
  name: string,
  window: { since: Date; until: Date },
): Promise<ExperimentKind> {
  const override = singleSearchParam(query.view);
  if (override === "generic") return "generic";
  if (override === "ranking") return "ranking-shadow";
  const summaries = await loadOrFallback({
    operation: "calibration_kind_detection",
    distinctId: `project:${projectId}`,
    fallback: new Map<string, ExperimentCalibrationSummary>(),
    load: () =>
      withStatementTimeout((db) =>
        createCalibrationService(createCalibrationQueries(db)).resolveCalibrationSummaries(
          projectId,
          [name],
          window,
        ),
      ),
  });
  return summaries.get(name)?.kind ?? "generic";
}
