import { FocusedGap } from "@/components/console/health/focused/FocusedGap";
import { HealthHeadline } from "@/components/console/health/focused/HealthHeadline";
import { IssueCategories } from "@/components/console/health/focused/IssueCategories";
import { SessionIssuesSummary } from "@/components/console/health/v2/SessionIssuesSummary";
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
import { groupedIssues } from "@/lib/views/health/grouped-issues";
import { issueCategories, orderedCategories, topFix } from "@/lib/views/health/issue-categories";
import { archivedCount } from "@/lib/views/health/session-issues/one-list";
import { stepReading } from "@/lib/views/run-steps/step-reading";

/**
 * Agent health: the Health score as one headline panel (Gian's), and what costs its points, in the
 * four categories the score counts by, those with issues first. The header, the states before a reading and the notices about
 * the data are the Summary's.
 */
export function FocusedHealthView(props: SummaryViewProps) {
  return <SummaryView {...props} content={<FocusedReading {...props} />} />;
}

function FocusedReading(props: SummaryViewProps) {
  const { projectId, model, state, imports, inferredTools, billingHref, lockedPlan = null } = props;
  const { gap, lane, runLabel, rows, score, line } = readyReading(props);
  const progress = model.earlyProgress ?? null;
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
      {score ? (
        <HealthHeadline
          score={score}
          early={!!model.earlyReading}
          progress={progress}
          topFixHref={topFix(rows)?.href ?? null}
          tasks={props.taskCompletion ?? null}
          hallucinations={props.hallucinationRate ?? null}
          coverage={model.coverage ?? null}
          now={props.now}
        />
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
      {/* Behind `sentimentAnalysis` (and `hallucinationDetection` for the rate): what the window's tasks came to, right above the issues. With a score the headline's task strip says it. */}
      {score ? null : props.taskCompletion ? (
        <TaskCompletionRow card={props.taskCompletion} hallucinations={props.hallucinationRate} />
      ) : props.hallucinationRate ? (
        <HallucinationRateRow card={props.hallucinationRate} windowDays={model.windowDays} />
      ) : null}
      {/* Runs with no tool call have no tool figure to show. */}
      {model.noToolCalls ? (
        <StepReadingSection
          reading={stepReading(projectId, model.noToolCalls)}
          coverage={model.coverage ?? null}
          completed={model.tiles.find((tile) => tile.key === "completed") ?? null}
        />
      ) : null}
      {/* Behind `sessionIssues`: the same Issues, under Ratel's groups, with the Pareto in one sentence and
          the session issues that have a proven fix; no Session issues section or page. Off, as today. */}
      {props.oneIssueList ? (
        (() => {
          const grouped = groupedIssues(rows, score, props.oneIssueList);
          const listed = grouped.categories.reduce((sum, one) => sum + one.issues + one.early, 0);
          const archived = archivedCount(props.oneIssueList.archived);
          // The count in the line takes in the session issues listed with their fix, and says what
          // is archived: never "0 issues" when the issues were archived.
          const counted = line.replace(
            /^[\d,]+ issues?\b/,
            `${listed.toLocaleString("en-US")} ${listed === 1 ? "issue" : "issues"}`,
          );
          const groupedLine =
            archived === 0
              ? counted
              : listed === 0
                ? `No open issues. ${archived.toLocaleString("en-US")} archived.`
                : `${counted} ${archived.toLocaleString("en-US")} archived.`;
          return (
            <IssueCategories
              projectId={projectId}
              categories={grouped.categories}
              openWithIssues={score !== null}
              sentence={grouped.sentence}
              lead={grouped.lead}
              fixFirst={grouped.fixFirst}
              tracesFirst
              closeOnOutsideClick
              complete={model.lockedCount === 0 && gap === null}
              line={groupedLine}
              windowLabel={runLabel}
              examplesAllowed={model.evidenceTurnsPerSignal > 0}
              lockedCount={model.lockedCount}
              upgradeHref={billingHref}
              lockedPlan={lockedPlan}
              dismissed={model.dismissed ?? []}
              calculating={score && model.earlyReading ? { progress } : null}
              archive={
                props.oneIssueList.archived
                  ? {
                      archived: props.oneIssueList.archived,
                      now: (props.now ?? new Date()).toISOString(),
                      count: archived,
                    }
                  : null
              }
              byModels={
                props.oneIssueList.page.reads || props.oneIssueList.page.found
                  ? {
                      reads: props.oneIssueList.page.reads ?? [],
                      found: props.oneIssueList.page.found ?? [],
                      days: props.oneIssueList.page.query.days,
                    }
                  : null
              }
            />
          );
        })()
      ) : (
        <>
          <IssueCategories
            projectId={projectId}
            categories={score ? orderedCategories(categories) : categories}
            openWithIssues={score !== null}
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
          {/* Behind `sessionIssues`: what goes wrong inside sessions, under the issues, with the way to its page. */}
          {props.sessionIssues ? <SessionIssuesSummary model={props.sessionIssues} /> : null}
        </>
      )}
    </>
  );
}
