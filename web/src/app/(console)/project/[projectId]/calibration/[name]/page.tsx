import { Skeleton, TextPlaceholder } from "@ratel/design-system/states";
import { Suspense } from "react";
import { CalibrationDetailSkeleton } from "@/components/console/calibration/CalibrationSkeletons";
import {
  CALIBRATION_BACK_LABEL,
  CALIBRATION_EYEBROW,
  DetailBackLink,
  DetailEyebrow,
  DetailHeader,
} from "@/components/console/calibration/DetailHeader";
import { RankingExperimentBadge } from "@/components/console/calibration/ExperimentBadge";
import { ExperimentSource } from "@/components/console/lineage/ExperimentSource";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
import { experimentNameFromPathSegment } from "@/lib/synthesis/traces/experiment-view";
import type { TraceListSearchParams } from "@/lib/synthesis/traces/view";
import {
  ExperimentComparisonActions,
  ExperimentComparisonBody,
  experimentComparisonSummary,
} from "./content";
import {
  RankingCalibrationActions,
  RankingCalibrationBody,
  rankingCalibrationSummary,
} from "./ranking-content";
import { readCalibrationDetail, readCalibrationScope } from "./reads";

export const metadata = { title: "Calibration comparison" };

type ScopedCalibrationDetailPageProps = {
  params: Promise<{ projectId: string; name: string }>;
  searchParams: Promise<TraceListSearchParams>;
};

type Route = { projectId: string; name: string; query: TraceListSearchParams };

/**
 * One calibration experiment: the ranking-shadow layout when it has comparison records, else the
 * span-aggregate comparison. Owned (ADR-0004): the project comes from the guarded route, a 404
 * outside the organization. The ranking view links the printable report.
 *
 * Synchronous: the header (the experiment's name from the address at once; the back link's
 * window, the layout's eyebrow, counts and controls each in a small Suspense) and the body in its
 * own, so a click shows the header before any read. Where the experiment came from sits above it.
 */
export default function ScopedCalibrationDetailPage({
  params,
  searchParams,
}: ScopedCalibrationDetailPageProps) {
  const route = Promise.all([params, searchParams]).then(
    ([{ projectId, name }, query]): Route => ({ projectId, name, query }),
  );
  return (
    <div className="flex flex-col gap-7">
      <div>
        <Lineage route={route} />
        <DetailHeader
          back={
            <Suspense fallback={<DetailBackLink>{CALIBRATION_BACK_LABEL}</DetailBackLink>}>
              {route.then((ids) => (
                <Back {...ids} />
              ))}
            </Suspense>
          }
          eyebrowRow={
            <Suspense fallback={<DetailEyebrow eyebrow={<TextPlaceholder className="w-36" />} />}>
              {route.then((ids) => (
                <Eyebrow {...ids} />
              ))}
            </Suspense>
          }
          title={
            <Suspense fallback={<TextPlaceholder className="w-64" />}>
              {params.then(({ name }) => experimentNameFromPathSegment(name))}
            </Suspense>
          }
          summary={
            <Suspense fallback={<TextPlaceholder className="w-56" />}>
              {route.then((ids) => (
                <Summary {...ids} />
              ))}
            </Suspense>
          }
          actions={
            <Suspense fallback={<Skeleton className="h-8 w-48" />}>
              {route.then((ids) => (
                <Actions {...ids} />
              ))}
            </Suspense>
          }
        />
      </div>
      <Suspense fallback={<CalibrationDetailSkeleton />}>
        {route.then((ids) => (
          <Body {...ids} />
        ))}
      </Suspense>
    </div>
  );
}

/** "From insight …" above the header (RC-45), one line held while it is read. */
function Lineage({ route }: { route: Promise<Route> }) {
  return (
    <Suspense
      fallback={
        <div className="mb-4 flex h-6 items-center">
          <TextPlaceholder className="w-48" />
        </div>
      }
    >
      {route.then((ids) => (
        <LineageSource {...ids} />
      ))}
    </Suspense>
  );
}

async function LineageSource({ projectId, name, query }: Route) {
  const scope = await readCalibrationScope(projectId, query);
  return scope ? (
    <ExperimentSource projectId={scope.project.id} name={experimentNameFromPathSegment(name)} />
  ) : null;
}

async function Back({ projectId, query }: Route) {
  const scope = await readCalibrationScope(projectId, query);
  return (
    <DetailBackLink href={scope ? `${scope.basePath}?${scope.range.toString()}` : null}>
      {CALIBRATION_BACK_LABEL}
    </DetailBackLink>
  );
}

async function Eyebrow({ projectId, name, query }: Route) {
  const read = await readCalibrationDetail(projectId, name, query);
  return read?.kind === "ranking" ? (
    <DetailEyebrow
      eyebrow={CALIBRATION_EYEBROW.ranking}
      beside={<RankingExperimentBadge label="ranking shadow" />}
    />
  ) : (
    <DetailEyebrow eyebrow={CALIBRATION_EYEBROW.generic} />
  );
}

async function Summary({ projectId, name, query }: Route) {
  const read = await readCalibrationDetail(projectId, name, query);
  if (!read) return null;
  return read.kind === "ranking"
    ? rankingCalibrationSummary(read.calibration)
    : experimentComparisonSummary(read.comparison);
}

async function Actions({ projectId, name, query }: Route) {
  const read = await readCalibrationDetail(projectId, name, query);
  if (!read) return null;
  return read.kind === "ranking" ? (
    <RankingCalibrationActions
      calibration={read.calibration}
      experimentName={read.name}
      basePath={read.basePath}
      projectId={read.project.id}
      range={read.range}
      view={read.view}
    />
  ) : (
    <ExperimentComparisonActions view={read.view} />
  );
}

async function Body({ projectId, name, query }: Route) {
  const read = await readCalibrationDetail(projectId, name, query);
  if (!read)
    return (
      <DatabaseUnavailableNotice>
        Calibration comparison becomes available once setup finishes.
      </DatabaseUnavailableNotice>
    );
  return read.kind === "ranking" ? (
    <RankingCalibrationBody calibration={read.calibration} />
  ) : (
    <ExperimentComparisonBody
      comparison={read.comparison}
      project={read.project}
      view={read.view}
    />
  );
}
