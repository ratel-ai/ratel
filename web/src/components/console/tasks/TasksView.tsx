import { buttonVariants } from "@ratel/design-system/button-variants";
import { PageBody } from "@ratel/design-system/page-header";
import { StatRow } from "@ratel/design-system/stat-row";
import { Callout, EmptyState } from "@ratel/design-system/states";
import Link from "next/link";
import type { ReactNode } from "react";
import { AnalysisStatus } from "@/components/console/freshness/AnalysisStatus";
import { readingSinceText } from "@/components/console/health/section-preview-model";
import { CoverageLine } from "@/components/console/health/v2/CoverageLine";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { TasksTable } from "@/components/console/tasks/TasksTable";
import { TopLevelTasksTable } from "@/components/console/tasks/TopLevelTasksTable";
import { DEFAULT_WORKFLOW_CONFIG } from "@/lib/readings/trace-signals/workflows/types";
import { analysisPending, type SectionProgress } from "@/lib/views/freshness/model";
import { formatRate } from "@/lib/views/health/self-corrections/page-model";
import { selfCorrectionsHref as selfCorrectionsPageHref } from "@/lib/views/health/self-corrections/paths";
import { absoluteTime, timeAgo } from "@/lib/views/intents/map/labels";
import { compactNumber } from "@/lib/views/intents/map/map-model";
import { formatShare, MISSING } from "@/lib/views/tasks/format";
import type { TaskListModel } from "@/lib/views/tasks/model";
import { agentHealthHref } from "@/lib/views/tasks/paths";

export const TASKS_TITLE = "Tasks";

const FRAME = "rounded-lg border border-line bg-raised dot-grid-backdrop";

/**
 * Agent health › Tasks: what does my agent do for an ask, and how well? Four
 * numbers, then every task: its name over its steps as tool pins joined by
 * arrows (what a task is, shown rather than said), its status, finish rate,
 * weakest step, self-corrections, intents and its issues and fixes; the last
 * row lists the asks no task handles. Before there is a reading, one
 * designed state sits where the table would. This is the page's body: the page draws the header
 * (`TASKS_TITLE`, `TasksHeaderActions`).
 */
export function TasksView({
  projectId,
  model,
  now,
  topLevel = false,
  progress = null,
  stepsView,
}: {
  projectId: string;
  model: TaskListModel;
  now: Date;
  topLevel?: boolean;
  /** Where the jobs behind tasks stand (RC-210); null reads as idle. */
  progress?: SectionProgress | null;
  /** By steps (ADR-0020): shown in place of the tasks. Absent, the tasks. */
  stepsView?: ReactNode;
}) {
  return (
    <PageBody wide className={model.state === "ready" || stepsView ? undefined : "flex-1"}>
      {/* The steps have a reading of their own, with its own note. */}
      {!stepsView && model.coverage?.low ? (
        <Callout tone="warning" title="These tasks cover a small part of your runs">
          <CoverageLine coverage={model.coverage} now={now} />
        </Callout>
      ) : null}
      {stepsView ? (
        stepsView
      ) : model.state === "ready" ? (
        <>
          <TasksStats projectId={projectId} model={model} now={now} />
          {model.readingSince ? (
            <Callout>{readingSinceText(model.readingSince, model.excludedRuns)}</Callout>
          ) : null}
          {topLevel ? (
            <TopLevelTasksTable projectId={projectId} rows={model.rows} />
          ) : (
            <TasksTable projectId={projectId} rows={model.rows} unserved={model.unserved} />
          )}
        </>
      ) : (
        <TasksState projectId={projectId} model={model} working={analysisPending(progress)} />
      )}
    </PageBody>
  );
}

/** The header's actions of Tasks: the view switch, then where the analysis stands. */
export function TasksHeaderActions({
  projectId,
  progress = null,
  viewSwitch,
}: {
  projectId: string;
  /** Where the jobs behind tasks stand (RC-210); null reads as idle. */
  progress?: SectionProgress | null;
  /** By tools / By steps (ADR-0020), beside the analysis status. Absent, no switch. */
  viewSwitch?: ReactNode;
}) {
  return (
    <>
      {viewSwitch}
      <AnalysisStatus projectId={projectId} section="tasks" initial={progress} />
    </>
  );
}

function TasksStats({
  projectId,
  model,
  now,
}: {
  projectId: string;
  model: TaskListModel;
  now: Date;
}) {
  const { stats } = model;
  return (
    <StatRow
      stats={[
        {
          label: "Tasks",
          value: compactNumber(stats.tasks),
          hint: (
            <>
              {model.windowDays ? `Last ${model.windowDays} days` : null}
              {model.readAt ? (
                <>
                  , read{" "}
                  <time dateTime={model.readAt.toISOString()} title={absoluteTime(model.readAt)}>
                    {timeAgo(model.readAt, now)}
                  </time>
                </>
              ) : null}
            </>
          ),
        },
        {
          label: "Runs in a task",
          value: compactNumber(stats.runsInTasks),
          hint:
            stats.allRuns > 0
              ? `${formatShare(Math.min(1, stats.runsInTasks / stats.allRuns))} of ${compactNumber(stats.allRuns)} runs`
              : undefined,
        },
        {
          label: "Finish rate",
          value: formatShare(stats.finishRate),
          hint: "Ended without a failed call",
        },
        {
          // The Self-corrections page's headline, counted and written as it is there.
          label: "Self-corrections per 100 turns",
          value: stats.correctionsPer100 === null ? MISSING : formatRate(stats.correctionsPer100),
          hint: stats.correctionsWindowDays
            ? `Every turn, last ${stats.correctionsWindowDays} days`
            : undefined,
          href: selfCorrectionsPageHref(projectId, {
            ...(stats.correctionsWindowDays ? { days: stats.correctionsWindowDays } : {}),
          }),
        },
      ]}
    />
  );
}

function TasksState({
  projectId,
  model,
  working,
}: {
  projectId: string;
  model: TaskListModel;
  working: boolean;
}) {
  const health = (
    <Link href={agentHealthHref(projectId)} className={buttonVariants({ variant: "secondary" })}>
      Open Agent health
    </Link>
  );
  // A blocked list waits on the agent's own data, not on our work.
  const reading = working && model.state !== "blocked";
  const [title, description] = reading
    ? [
        "Working out your tasks",
        "Agent health is reading your latest runs. Tasks fill in here when it finishes, and this page updates on its own.",
      ]
    : model.state === "blocked" && model.blocked === "mixed_runs"
      ? [
          "Runs mix several asks",
          "Your agent's calls arrive without a turn id, so one run holds several people's asks. Send a turn id with each ask and tasks appear after the next reading.",
        ]
      : model.state === "blocked"
        ? ["No tool calls yet", "Tasks appear once your agent's runs call tools."]
        : model.state === "no_tasks"
          ? [
              "No task repeats yet",
              `A task shows up once at least ${DEFAULT_WORKFLOW_CONFIG.minSupport} runs use the same ${DEFAULT_WORKFLOW_CONFIG.minSize} or more tools together.`,
            ]
          : ["No tasks yet", "Tasks appear after Agent health reads your agent's runs."];
  return (
    <section
      aria-label={title}
      className={`${FRAME} flex flex-1 flex-col justify-center`}
      data-tasks-state={model.state}
    >
      <EmptyState
        emblem
        working={reading}
        title={title}
        description={description}
        action={reading ? undefined : health}
      />
    </section>
  );
}

export function TasksNoDatabase() {
  return (
    <DatabaseUnavailable title={TASKS_TITLE}>
      Tasks become available once setup finishes.
    </DatabaseUnavailable>
  );
}
