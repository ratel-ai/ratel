import { FocusedGap } from "@/components/console/health/focused/FocusedGap";
import { FocusedScore } from "@/components/console/health/focused/FocusedScore";
import { HealthHeadline } from "@/components/console/health/focused/HealthHeadline";
import { IssueCategories } from "@/components/console/health/focused/IssueCategories";
import { StepReadingSection } from "@/components/console/health/v2/StepReadingSection";
import {
  LeadingCallouts,
  readyReading,
  SummaryView,
  type SummaryViewProps,
  TrailingCallouts,
} from "@/components/console/health/v2/SummaryView";
import {
  HallucinationRateRow,
  TaskCompletionRow,
} from "@/components/console/health/v2/TaskCompletionRow";
import { issueCategories, orderedCategories, topFix } from "@/lib/views/health/issue-categories";
import { stepReading } from "@/lib/views/run-steps/step-reading";

/**
 * Agent health: the Health score, and what costs its points, in the four
 * categories the score counts by. The header, the states before a reading and the notices about
 * the data are the Summary's.
 */
export function FocusedHealthView(props: SummaryViewProps) {
  return <SummaryView {...props} content={<FocusedReading {...props} />} />;
}

function FocusedReading(props: SummaryViewProps) {
  const { projectId, model, state, imports, inferredTools, billingHref, lockedPlan = null } = props;
  const { gap, lane, runLabel, rows, score, line } = readyReading(props);
  const progress = model.earlyProgress ?? null;
  const revamp = props.revamp === true && score !== null;
  const categories = issueCategories(rows, score);
  return (
    <>
      <LeadingCallouts
        state={state}
        model={model}
        imports={imports}
        inferredTools={inferredTools}
        importIssues={props.importIssues ?? null}
      />
      {revamp && score ? (
        <HealthHeadline
          score={score}
          early={!!model.earlyReading}
          progress={progress}
          topFixHref={topFix(rows)?.href ?? null}
          tasks={props.taskCompletion ?? null}
          hallucinations={props.hallucinationRate ?? null}
        />
      ) : score ? (
        <FocusedScore score={score} early={!!model.earlyReading} progress={progress} />
      ) : gap ? (
        <FocusedGap gap={gap} lane={lane} />
      ) : null}
      <TrailingCallouts
        projectId={projectId}
        state={state}
        model={model}
        imports={imports}
        score={score}
      />
      {/* Behind `sentimentAnalysis` (and `hallucinationDetection` for the rate): what the window's tasks came to, right above the issues. */}
      {revamp ? null : props.taskCompletion ? (
        <TaskCompletionRow card={props.taskCompletion} hallucinations={props.hallucinationRate} />
      ) : props.hallucinationRate ? (
        <HallucinationRateRow card={props.hallucinationRate} windowDays={model.windowDays} />
      ) : null}
      {/* Behind `toollessRunHealth`: runs with no tool call have no tool figure to show. */}
      {model.noToolCalls ? (
        <StepReadingSection
          reading={stepReading(projectId, model.noToolCalls)}
          completed={model.tiles.find((tile) => tile.key === "completed") ?? null}
        />
      ) : null}
      <IssueCategories
        projectId={projectId}
        categories={revamp ? orderedCategories(categories) : categories}
        openWithIssues={revamp}
        // What a plan or a gap hides could be in any category, and the score counts what a plan hides.
        complete={model.lockedCount === 0 && gap === null}
        line={line}
        windowLabel={runLabel}
        examplesAllowed={model.evidenceTurnsPerSignal > 0}
        lockedCount={model.lockedCount}
        upgradeHref={billingHref}
        lockedPlan={lockedPlan}
        dismissed={model.dismissed ?? []}
        calculating={score && model.earlyReading ? { progress } : null}
      />
    </>
  );
}
