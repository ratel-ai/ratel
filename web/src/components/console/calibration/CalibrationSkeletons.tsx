import { TextPlaceholder } from "@ratel/design-system/states";
import {
  CALIBRATION_BACK_LABEL,
  DetailHeader,
  MISMATCHES_EYEBROW,
  SELECTION_EYEBROW,
} from "@/components/console/calibration/DetailHeader";
import { ProjectRouteSkeleton } from "@/components/console/calibration/ProjectRouteSkeleton";

/**
 * A calibration experiment while it loads: the page's real header (the back link to the list,
 * then the eyebrow, name and counts, which wait on the experiment: its kind picks the eyebrow).
 */
export function CalibrationDetailSkeleton() {
  return (
    <ProjectRouteSkeleton
      variant="detail"
      header={
        <DetailHeader
          enter={false}
          back={{ label: CALIBRATION_BACK_LABEL }}
          eyebrow={<TextPlaceholder className="w-36" />}
          title={<TextPlaceholder className="w-64" />}
          summary={<TextPlaceholder className="w-56" />}
        />
      }
    />
  );
}

/** A selection while it loads: the inspector's real header, the experiment and the id waiting. */
export function SelectionSkeleton() {
  return (
    <ProjectRouteSkeleton
      variant="detail"
      header={
        <DetailHeader
          enter={false}
          back={{
            label: (
              <>
                Back to <TextPlaceholder className="w-24" />
              </>
            ),
          }}
          eyebrow={SELECTION_EYEBROW}
          title={<TextPlaceholder className="w-72" />}
          titleStyle="mono"
        />
      }
    />
  );
}

/** The mismatch browser while it loads: its real header, the experiment's name and counts waiting. */
export function MismatchesSkeleton() {
  return (
    <ProjectRouteSkeleton
      variant="table"
      header={
        <DetailHeader
          enter={false}
          back={{
            label: (
              <>
                Back to <TextPlaceholder className="w-24" />
              </>
            ),
          }}
          eyebrow={MISMATCHES_EYEBROW}
          title={<TextPlaceholder className="w-64" />}
          summary={<TextPlaceholder className="w-48" />}
        />
      }
    />
  );
}
