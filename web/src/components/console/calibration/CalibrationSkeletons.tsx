import { ProjectRouteBodySkeleton } from "@/components/console/calibration/ProjectRouteSkeleton";

/**
 * The calibration pages' bodies while they load. Each page draws its real header (`DetailHeader`)
 * itself, outside its Suspense, so a skeleton draws only the body.
 */

/** An experiment's body: its panels. */
export function CalibrationDetailSkeleton() {
  return <ProjectRouteBodySkeleton variant="detail" />;
}

/** A selection's body: its query, agreement and records. */
export function SelectionSkeleton() {
  return <ProjectRouteBodySkeleton variant="detail" />;
}

/** The mismatch browser's body: the filter row and the table. */
export function MismatchesSkeleton() {
  return <ProjectRouteBodySkeleton variant="table" />;
}
