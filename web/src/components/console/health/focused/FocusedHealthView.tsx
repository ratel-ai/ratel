import { FocusedGap } from "@/components/console/health/focused/FocusedGap";
import { FocusedScore } from "@/components/console/health/focused/FocusedScore";
import { IssueCategories } from "@/components/console/health/focused/IssueCategories";
import { OneIssueList } from "@/components/console/health/focused/OneIssueList";
import { SessionIssuesSummary } from "@/components/console/health/v2/SessionIssuesSummary";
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
import { issueCategories } from "@/lib/views/health/issue-categories";

/**
 * Agent health: the Health score, and what costs its points, in the four
 * categories the score counts by. The header, the states before a reading and the notices about
 * the data are the Summary's.
 */
export function FocusedHealthView(props: SummaryViewProps) {
  return <SummaryView {...props} content={<FocusedReading {...props} />} />;
}

/** "If fixed" points by issue id, each member of a row with the row's points; none without a score. */
function pointsBySignal(rows: readonly { memberIds: readonly string[]; points?: number }[]) {
  const points: Record<string, number> = {};
  for (const row of rows)
    if (row.points !== undefined) for (const id of row.memberIds) points[id] = row.points;
  return points;
}

function FocusedReading(props: SummaryViewProps) {
  const { projectId, model, state, imports, inferredTools, billingHref, lockedPlan = null } = props;
  const { gap, lane, runLabel, rows, score, line } = readyReading(props);
  const progress = model.earlyProgress ?? null;
  return (
    <>
      <LeadingCallouts
        state={state}
        model={model}
        imports={imports}
        inferredTools={inferredTools}
      />
      {score ? (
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
      {props.taskCompletion ? (
        <TaskCompletionRow card={props.taskCompletion} hallucinations={props.hallucinationRate} />
      ) : props.hallucinationRate ? (
        <HallucinationRateRow card={props.hallucinationRate} windowDays={model.windowDays} />
      ) : null}
      {/* Behind `healthOneIssueList`: its own issues and the session issues in one list, in place of the two sections. */}
      {props.oneIssueList ? (
        <OneIssueList
          model={props.oneIssueList}
          now={new Date().toISOString()}
          points={pointsBySignal(rows)}
          lockedCount={model.lockedCount}
          upgradeHref={billingHref}
          lockedPlan={lockedPlan}
          dismissed={model.dismissed ?? []}
        />
      ) : (
        <>
          <IssueCategories
            projectId={projectId}
            categories={issueCategories(rows, score)}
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
          {/* Behind `healthSessionIssues`: what goes wrong inside sessions, under the issues, with the way to its page. */}
          {props.sessionIssues ? <SessionIssuesSummary model={props.sessionIssues} /> : null}
        </>
      )}
    </>
  );
}
