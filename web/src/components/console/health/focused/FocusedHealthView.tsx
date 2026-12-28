import type { ReactNode } from "react";
import { FocusedGap } from "@/components/console/health/focused/FocusedGap";
import { FocusedScore } from "@/components/console/health/focused/FocusedScore";
import { IssueCategories } from "@/components/console/health/focused/IssueCategories";
import { SessionIssuesSummary } from "@/components/console/health/v2/SessionIssuesSummary";
import { StepReadingSection } from "@/components/console/health/v2/StepReadingSection";
import {
  LeadingCallouts,
  readyReading,
  readyScore,
  SummaryView,
  type SummaryViewProps,
  TrailingCallouts,
} from "@/components/console/health/v2/SummaryView";
import { TaskStrip } from "@/components/console/health/v2/TaskStrip";
import { groupedIssues } from "@/lib/views/health/grouped-issues";
import { issueCategories } from "@/lib/views/health/issue-categories";
import { archivedCount } from "@/lib/views/health/session-issues/one-list";
import { stepReading } from "@/lib/views/run-steps/step-reading";

/**
 * Agent health: the Health score, and what costs its points, in the four
 * categories the score counts by. The header, the states before a reading and the notices about
 * the data are the Summary's.
 *
 * The reading is drawn from parts (`ReadingParts`, `ScoreCard`, `TasksCard`, `ReadingIssues`): this
 * view draws them all from one set of props; the page draws the same parts, each behind its own
 * Suspense with the read it waits on, so a slow read holds back only its part.
 */
export function FocusedHealthView(props: SummaryViewProps) {
  return <SummaryView {...props} content={<FocusedReading {...props} />} />;
}

function FocusedReading(props: SummaryViewProps) {
  const strip = taskStrip(props);
  const score = readyScore(props.model);
  return (
    <ReadingParts
      {...props}
      score={score ? <ScoreCard {...props} strip={strip} /> : <ReadingGap model={props.model} />}
      tasksCard={!score && strip ? <TasksCard>{strip}</TasksCard> : null}
      issues={
        <ReadingIssues
          {...props}
          sessionIssuesRow={
            props.sessionIssues ? <SessionIssuesSummary model={props.sessionIssues} /> : null
          }
        />
      }
    />
  );
}

/** What the window's tasks came to (`sentimentAnalysis`, `hallucinationDetection`); null with neither. */
export function taskStrip(
  props: Pick<SummaryViewProps, "model" | "taskCompletion" | "hallucinationRate">,
): ReactNode {
  return props.taskCompletion || props.hallucinationRate ? (
    <TaskStrip
      card={props.taskCompletion ?? null}
      hallucinations={props.hallucinationRate ?? null}
      windowDays={props.model.windowDays}
    />
  ) : null;
}

/**
 * A ready reading, in the page's order: the notices before the score, the score (or why there is
 * none), the notices after it, what the tasks came to without a score, the steps of runs with no
 * tool call, then the issues. The parts that wait on their own reads come in as nodes.
 */
export function ReadingParts({
  score,
  tasksCard,
  issues,
  ...props
}: Pick<
  SummaryViewProps,
  "projectId" | "model" | "state" | "imports" | "inferredTools" | "importIssues"
> & {
  /** `ScoreCard` with a score, `ReadingGap` without one. */
  score: ReactNode;
  /** `TasksCard`, drawn only without a score. */
  tasksCard: ReactNode;
  /** `ReadingIssues`. */
  issues: ReactNode;
}) {
  const { projectId, model, state, imports, inferredTools } = props;
  return (
    <>
      <LeadingCallouts
        state={state}
        model={model}
        imports={imports}
        inferredTools={inferredTools}
        importIssues={props.importIssues ?? null}
      />
      {score}
      <TrailingCallouts
        projectId={projectId}
        state={state}
        model={model}
        imports={imports}
        score={readyScore(model)}
      />
      {tasksCard}
      {/* Runs with no tool call have no tool figure to show. */}
      {model.noToolCalls ? (
        <StepReadingSection
          reading={stepReading(projectId, model.noToolCalls)}
          coverage={model.coverage ?? null}
          completed={model.tiles.find((tile) => tile.key === "completed") ?? null}
        />
      ) : null}
      {issues}
    </>
  );
}

/** Without a score: why, when the runs cannot carry one. */
export function ReadingGap({ model }: Pick<SummaryViewProps, "model">) {
  const { gap, lane } = readyReading({ projectId: "", model, tasks: null, fixes: null });
  return gap ? <FocusedGap gap={gap} lane={lane} /> : null;
}

/**
 * The score's card. Its lead names the first fix of the issue list, so it reads the fixes (and,
 * behind `sessionIssues`, the one list); it never needs the tasks. `strip` sits beside the score.
 */
export function ScoreCard({
  strip,
  ...props
}: Pick<SummaryViewProps, "projectId" | "model" | "tasks" | "fixes" | "oneIssueList" | "now"> & {
  strip: ReactNode;
}) {
  const { model } = props;
  const { rows, score } = readyReading(props);
  if (!score) return null;
  // Behind `sessionIssues`: Ratel's groups in place of the score's four levels.
  const grouped = props.oneIssueList ? groupedIssues(rows, score, props.oneIssueList) : null;
  return (
    <FocusedScore
      score={score}
      categories={grouped ? grouped.categories : issueCategories(rows, score)}
      fixFirst={grouped?.fixFirst ?? []}
      early={!!model.earlyReading}
      progress={model.earlyProgress ?? null}
      coverage={model.coverage ?? null}
      now={props.now}
    >
      {strip}
    </FocusedScore>
  );
}

/** Without a score, what the tasks came to stands in a card of its own. */
export function TasksCard({ children }: { children: ReactNode }) {
  return (
    <section
      aria-label="Task outcomes"
      className="rounded-lg border border-line bg-raised p-5 shadow-card *:max-w-sm sm:p-6"
    >
      {children}
    </section>
  );
}

/**
 * The issues, under the score's four levels or, behind `sessionIssues`, under Ratel's groups.
 * `sessionIssuesRow` follows the four levels (the one list takes the session issues in).
 */
export function ReadingIssues({
  sessionIssuesRow,
  ...props
}: Pick<
  SummaryViewProps,
  "projectId" | "model" | "tasks" | "fixes" | "oneIssueList" | "billingHref" | "lockedPlan" | "now"
> & { sessionIssuesRow: ReactNode }) {
  const { projectId, model, billingHref, lockedPlan = null } = props;
  const { gap, runLabel, rows, score, line } = readyReading(props);
  const progress = model.earlyProgress ?? null;
  // Behind `sessionIssues`: the same Issues, under Ratel's groups, with the Pareto in one sentence and
  // the session issues that have a proven fix; no Session issues section or page. Off, as today.
  const grouped = props.oneIssueList ? groupedIssues(rows, score, props.oneIssueList) : null;
  if (props.oneIssueList && grouped) {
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
        sentence={grouped.sentence}
        lead={grouped.lead}
        fixFirst={grouped.fixFirst}
        withFix={grouped.withFix}
        notes={grouped.notes}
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
  }
  return (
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
      {/* Behind `sessionIssues`: what goes wrong inside sessions, under the issues, with the way to its page. */}
      {sessionIssuesRow}
    </>
  );
}
