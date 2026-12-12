import { TextPlaceholder } from "@ratel/design-system/states";
import { ProjectRouteSkeleton } from "@/components/console/calibration/ProjectRouteSkeleton";
import { BackLink } from "@/components/console/traces/compare/BackLink";
import {
  TRACE_COMPARE_BACK_LABEL,
  TraceCompareHeader,
} from "@/components/console/traces/compare/TraceCompareView";

const identity = () => ({
  name: <TextPlaceholder className="w-48" />,
  traceId: <TextPlaceholder className="w-40" />,
});

/** Compare while it loads: the back link and the page's real header, each trace's name and id waiting. */
export function TraceCompareSkeleton() {
  return (
    <ProjectRouteSkeleton
      variant="detail"
      header={
        <div className="flex flex-col gap-5">
          <BackLink>{TRACE_COMPARE_BACK_LABEL}</BackLink>
          <TraceCompareHeader enter={false} left={identity()} right={identity()} />
        </div>
      }
    />
  );
}
