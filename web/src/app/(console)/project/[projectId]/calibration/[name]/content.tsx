import type { ReactNode } from "react";
import { ArmComparisonGrid } from "@/components/console/calibration/ArmComparisonGrid";
import { CapabilityRankDiffTable } from "@/components/console/calibration/CapabilityRankDiffTable";
import { DateRangeControl } from "@/components/console/calibration/DateRangeControl";
import { ExperimentConversionPanel } from "@/components/console/calibration/ExperimentConversionPanel";
import { ExperimentIssuesPanel } from "@/components/console/calibration/ExperimentIssuesPanel";
import { ExperimentLifecyclePanels } from "@/components/console/calibration/ExperimentLifecyclePanels";
import {
  supplementaryReadTimeoutMs,
  withStatementTimeout,
} from "@/lib/platform/db/statement-timeout";
import { createExperimentService } from "@/lib/synthesis/experiments/service";
import { loadExperimentDetailSurface } from "@/lib/synthesis/experiments/surface-loaders";
import type { ExperimentComparison } from "@/lib/synthesis/experiments/types";
import { createExperimentQueries } from "@/lib/synthesis/traces/experiment-queries";
import { selectVisibleArms } from "@/lib/synthesis/traces/experiment-view";
import type { TraceListView } from "@/lib/synthesis/traces/view";

/**
 * The span-aggregate experiment comparison: arms against the baseline, findings,
 * shadow reliability, conversion and the capability rank diff. The calibration
 * detail renders it for experiments without comparison records; the page draws the
 * header (`DetailHeader`) with this layout's counts and controls.
 */

/** The comparison, its lifecycle and conversion; null when the experiment has no spans. */
export function loadExperimentComparison(
  projectId: string,
  name: string,
  window: { since: Date; until: Date },
): Promise<ExperimentComparison | null> {
  const supplementaryTimeoutMs = supplementaryReadTimeoutMs();
  const service = (db: Parameters<typeof createExperimentQueries>[0]) =>
    createExperimentService(createExperimentQueries(db));
  return loadExperimentDetailSurface(
    { distinctId: `project:${projectId}` },
    {
      loadComparison: () =>
        withStatementTimeout((db) => service(db).getExperimentComparison(projectId, name, window), {
          operation: "experiment_comparison",
        }),
      loadLifecycle: () =>
        withStatementTimeout((db) => service(db).getExperimentLifecycle(projectId, name, window), {
          operation: "experiment_lifecycle",
          timeoutMs: supplementaryTimeoutMs,
        }),
      loadConversion: () =>
        withStatementTimeout((db) => service(db).getExperimentConversion(projectId, name, window), {
          operation: "experiment_conversion",
          timeoutMs: supplementaryTimeoutMs,
        }),
    },
  );
}

/** The header's line of counts: the baseline, the arms, the findings. */
export function experimentComparisonSummary(comparison: ExperimentComparison): ReactNode {
  return (
    <>
      Baseline{" "}
      <span className="font-mono text-cream-dim [overflow-wrap:anywhere]">
        {comparison.baselineArm}
      </span>
      {" · "}
      {comparison.arms.length} arm
      {comparison.arms.length === 1 ? "" : "s"}
      {" · "}
      {comparison.issues.length} finding
      {comparison.issues.length === 1 ? "" : "s"}
    </>
  );
}

/** The header's controls: the window. */
export function ExperimentComparisonActions({ view }: { view: TraceListView }) {
  return (
    <DateRangeControl
      reach="page"
      preset={view.range.preset}
      from={view.range.from}
      to={view.range.to}
      unified
    />
  );
}

/**
 * The comparison's body. No mode tag beside the eyebrow: it named the execution mode and nothing
 * else. Where the mode changes how these numbers should be read, the page says so in words: the
 * notice above Arm comparison, the mixed-execution warning below, and whether Shadow agreement
 * renders at all.
 */
export function ExperimentComparisonBody({
  comparison,
  project,
  view,
}: {
  comparison: ExperimentComparison;
  project: { id: string; slug: string };
  view: TraceListView;
}) {
  const traceRoot = `/project/${project.id}/traces`;
  const visibleArms = selectVisibleArms(comparison.arms, comparison.baselineArm);

  return (
    <div className="flex flex-col gap-6">
      {comparison.mode === "mixed" && (
        <div className="rounded-xl border border-accent-mark/25 bg-accent-mark/[0.055] px-4 py-3 text-xs leading-relaxed text-cream-dim">
          <span className="font-mono text-[10px] uppercase tracking-wide text-accent-mark">
            Mixed execution
          </span>
          <span className="ml-2">
            Some traces contain multiple arms while others contain one. Aggregate deltas are useful
            for direction, not causal attribution.
          </span>
        </div>
      )}

      <ArmComparisonGrid
        arms={comparison.arms}
        baselineArm={comparison.baselineArm}
        mode={comparison.mode}
      />

      <ExperimentIssuesPanel
        issues={comparison.issues}
        context={{
          experimentName: comparison.name,
          traceRoot,
          project: project.slug,
          range: view.range.preset,
          ...(view.range.preset === "custom" ? { from: view.range.from, to: view.range.to } : {}),
        }}
      />

      {/* Shadow agreement only means anything when an arm actually ran in
          shadow. On a pure split experiment there is nothing to agree with, so
          the panel used to render a "genuine zero, not an ingestion gap" notice
          that reads as a fault rather than as "not applicable here". */}
      {comparison.lifecycleDiagnostics && comparison.mode !== "split" && (
        <ExperimentLifecyclePanels
          metrics={comparison.arms.flatMap(({ lifecycle }) => (lifecycle ? [lifecycle] : []))}
          diagnostics={comparison.lifecycleDiagnostics}
        />
      )}

      {comparison.conversionSummary && (
        <ExperimentConversionPanel
          arms={comparison.arms.map(({ arm, conversion }) => ({
            arm,
            conversion,
          }))}
          summary={comparison.conversionSummary}
        />
      )}

      <CapabilityRankDiffTable
        comparison={comparison.capabilities}
        baselineArm={comparison.baselineArm}
        arms={visibleArms.map(({ arm }) => arm)}
      />
    </div>
  );
}
