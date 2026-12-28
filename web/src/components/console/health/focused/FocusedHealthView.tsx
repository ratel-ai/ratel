import type { ComponentProps } from "react";
import { FocusedGap } from "@/components/console/health/focused/FocusedGap";
import { FocusedScore } from "@/components/console/health/focused/FocusedScore";
import { IssueCategories } from "@/components/console/health/focused/IssueCategories";
import { StreamedIssues } from "@/components/console/health/focused/StreamedIssues";
import type { ListedTaskIssues } from "@/components/console/health/focused/TaskIssuePanel";
import { SessionIssuesSummary } from "@/components/console/health/v2/SessionIssuesSummary";
import { StepReadingSection } from "@/components/console/health/v2/StepReadingSection";
import {
  LeadingCallouts,
  readyReading,
  SummaryView,
  type SummaryViewProps,
  TrailingCallouts,
} from "@/components/console/health/v2/SummaryView";
import { TaskStrip } from "@/components/console/health/v2/TaskStrip";
import { abilityFixLinks } from "@/lib/views/fixes/ability-fixes";
import { groupedIssues } from "@/lib/views/health/grouped-issues";
import { issueCategories } from "@/lib/views/health/issue-categories";
import { archivedCount } from "@/lib/views/health/session-issues/one-list";
import { issueHomes } from "@/lib/views/health/task-issues/place";
import type { ListedRows } from "@/lib/views/health/task-issues/reason-issues";
import { type IssueHomes, taskIssuesView } from "@/lib/views/health/task-issues/view";
import { stepReading } from "@/lib/views/run-steps/step-reading";

/**
 * Agent health: the Health score, and what costs its points, in the four
 * categories the score counts by. The header, the states before a reading and the notices about
 * the data are the Summary's.
 */
export function FocusedHealthView(props: SummaryViewProps) {
  return (
    <SummaryView
      {...props}
      content={<FocusedReading {...props} />}
      listedRows={() => listedRows(props)}
    />
  );
}

/** By session issue: the row of the list that tells it. */
function listedRows(props: SummaryViewProps): ListedRows {
  if (!props.oneIssueList) return {};
  const { rows, score } = readyReading(props);
  const { categories } = groupedIssues(rows, score, props.oneIssueList);
  const byKey = new Map(categories.flatMap((one) => one.rows).map((row) => [row.key, row]));
  return Object.fromEntries(
    Object.entries(issueHomes(categories, props.oneIssueList.health?.matched)).flatMap(
      ([id, home]) => {
        const row = byKey.get(home.row);
        return row ? [[id, { peek: row.peek, title: row.title }]] : [];
      },
    ),
  );
}

function FocusedReading(props: SummaryViewProps) {
  const { projectId, model, state, imports, inferredTools, billingHref, lockedPlan = null } = props;
  const { gap, lane, runLabel, rows, score, line } = readyReading(props);
  const progress = model.earlyProgress ?? null;
  // Behind `sessionIssues`: Ratel's groups in place of the score's four levels.
  const grouped = props.oneIssueList ? groupedIssues(rows, score, props.oneIssueList) : null;
  const categories = grouped ? grouped.categories : issueCategories(rows, score);
  // Behind `sentimentAnalysis` (and `hallucinationDetection` for the rate): what the window's tasks came to.
  const tasks =
    props.taskCompletion || props.hallucinationRate ? (
      <TaskStrip
        card={props.taskCompletion ?? null}
        hallucinations={props.hallucinationRate ?? null}
        windowDays={model.windowDays}
      />
    ) : null;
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
        <FocusedScore
          score={score}
          categories={categories}
          fixFirst={grouped?.fixFirst ?? []}
          early={!!model.earlyReading}
          progress={progress}
          coverage={model.coverage ?? null}
          now={props.now}
        >
          {tasks}
        </FocusedScore>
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
      {/* Without a score, what the tasks came to stands in a card of its own. */}
      {!score && tasks ? (
        <section
          aria-label="Task outcomes"
          className="rounded-lg border border-line bg-raised p-5 shadow-card *:max-w-sm sm:p-6"
        >
          {tasks}
        </section>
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
      {props.oneIssueList && grouped ? (
        (() => {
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
          const listProps: ComponentProps<typeof IssueCategories> = {
            projectId,
            // Task completion above tells how tasks end: the score's own rate beside it is another number.
            categories: props.taskCompletion
              ? grouped.categories.map((one) => ({
                  ...one,
                  rates: one.rates.filter(({ pillar }) => pillar !== "tasks"),
                }))
              : grouped.categories,
            sentence: grouped.sentence,
            lead: grouped.lead,
            fixFirst: grouped.fixFirst,
            withFix: grouped.withFix,
            notes: grouped.notes,
            tracesFirst: true,
            closeOnOutsideClick: true,
            complete: model.lockedCount === 0 && gap === null,
            line: groupedLine,
            windowLabel: runLabel,
            examplesAllowed: model.evidenceTurnsPerSignal > 0,
            lockedCount: model.lockedCount,
            upgradeHref: billingHref,
            lockedPlan: lockedPlan,
            dismissed: model.dismissed ?? [],
            calculating: score && model.earlyReading ? { progress } : null,
            archive: props.oneIssueList.archived
              ? {
                  archived: props.oneIssueList.archived,
                  now: (props.now ?? new Date()).toISOString(),
                  count: archived,
                }
              : null,
            byModels:
              props.oneIssueList.page.reads || props.oneIssueList.page.found
                ? {
                    reads: props.oneIssueList.page.reads ?? [],
                    found: props.oneIssueList.page.found ?? [],
                    days: props.oneIssueList.page.query.days,
                  }
                : null,
          };
          const { page, health, fixLinks } = props.oneIssueList;
          // Behind `sessionIssues` and `sentimentAnalysis`: the issues behind failed tasks join the
          // list when they are matched; the list never waits for them.
          return props.taskIssues ? (
            <StreamedIssues
              {...listProps}
              tasks={listedTaskIssues({
                report: props.taskIssues,
                turn: props.issueTurn ?? null,
                homes: issueHomes(grouped.categories, health?.matched),
                fixLinks: fixLinks ?? {},
                tokensMeasured: page.sent.tokensMeasured,
                now: (props.now ?? new Date()).toISOString(),
              })}
            />
          ) : (
            <IssueCategories {...listProps} />
          );
        })()
      ) : (
        <>
          <IssueCategories
            projectId={projectId}
            categories={categories}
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

/** The matched tasks as the list takes them, with the turn the address opens; null when they could not be read. */
async function listedTaskIssues({
  report,
  turn,
  homes,
  fixLinks,
  ...rest
}: Omit<ListedTaskIssues, "view" | "turn"> & {
  report: NonNullable<SummaryViewProps["taskIssues"]>;
  turn: NonNullable<SummaryViewProps["issueTurn"]> | null;
  homes: IssueHomes;
}): Promise<ListedTaskIssues | null> {
  const [read, opened] = await Promise.all([report, turn]);
  if (!read) return null;
  return {
    view: taskIssuesView(read, homes),
    turn: opened,
    fixLinks: { ...fixLinks, ...abilityFixLinks(read.projectId, read.abilities.rows) },
    ...rest,
  };
}
