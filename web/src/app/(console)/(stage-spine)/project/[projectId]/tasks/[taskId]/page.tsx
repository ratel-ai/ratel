import { buttonVariants } from "@ratel/design-system/button-variants";
import { Page, PageBody } from "@ratel/design-system/page-header";
import { Section } from "@ratel/design-system/section";
import { TextPlaceholder } from "@ratel/design-system/states";
import Link from "next/link";
import { cache, Suspense } from "react";
import { TaskEvals } from "@/app/(console)/(stage-spine)/project/[projectId]/tasks/[taskId]/TaskEvals";
import { TaskLiveScoring } from "@/app/(console)/(stage-spine)/project/[projectId]/tasks/[taskId]/TaskScoring";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
import { TaskGone } from "@/components/console/tasks/TaskGone";
import { TaskStatusBadge } from "@/components/console/tasks/TaskMarks";
import { TaskSkeleton } from "@/components/console/tasks/TasksSkeleton";
import { TaskTitle, TaskView } from "@/components/console/tasks/TaskView";
import { tasksCrumbs } from "@/lib/console/crumbs";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { dbConfigured } from "@/lib/platform/db/request";
import {
  parseSourceParam,
  SOURCE_PARAM,
  sourceParamOf,
  withSourceParam,
} from "@/lib/views/sources/param";
import { taskEvalSetFor } from "@/lib/views/task-evals/store";
import { buildTaskDetail, taskNames } from "@/lib/views/tasks/model";
import { loadTaskExamples, loadTaskFixes, loadTasksInputs } from "@/lib/views/tasks/page-model";
import { topLevelTasksHref } from "@/lib/views/tasks/paths";

export const metadata = { title: "Task" };

type TaskPageProps = {
  params: Promise<{ projectId: string; taskId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/** The task's address: the `source` chosen on the Tasks list (FCI-85), null for the whole project. */
type TaskQuery = { projectId: string; taskId: string; source: string | null };

/**
 * Reuse the current task detail and keep its session routes. Owned (ADR-0004): the project comes
 * from the console scope; the stage spine and session replay are the env flags.
 *
 * Synchronous: the header (the crumb to Tasks at once; the task's name, its line and its status
 * each in a small Suspense) and the body in its own, so a click shows the header before any read.
 */
export default function TaskPage({ params, searchParams }: TaskPageProps) {
  const query = Promise.all([params, searchParams]).then(
    ([{ projectId, taskId }, search]): TaskQuery => ({
      projectId,
      taskId,
      source: sourceParamOf(parseSourceParam(search[SOURCE_PARAM])),
    }),
  );
  return (
    <Page>
      <ConsoleHeader
        // One crumb: on a phone the task's name keeps the room (the rail says Agent health).
        crumbs={tasksCrumbs()}
        title={
          <Suspense
            fallback={
              <span className="inline-flex min-w-0 items-center gap-2.5">
                {/* The task's colour bar, then its name. */}
                <span aria-hidden className="inline-block h-5 w-1 shrink-0 rounded-full bg-hover" />
                <span className="sr-only">Task</span>
                <TextPlaceholder className="w-48" />
              </span>
            }
          >
            {query.then((ids) => (
              <TaskName {...ids} />
            ))}
          </Suspense>
        }
        description={
          <Suspense fallback={<TextPlaceholder className="w-96" />}>
            {query.then((ids) => (
              <TaskDescription {...ids} />
            ))}
          </Suspense>
        }
        actions={
          <Suspense
            fallback={
              <span className="text-sm">
                <TextPlaceholder className="w-16" />
              </span>
            }
          >
            {query.then((ids) => (
              <TaskStatus {...ids} />
            ))}
          </Suspense>
        }
      />
      <Suspense fallback={<TaskSkeleton />}>
        {query.then((ids) => (
          <TaskBody {...ids} />
        ))}
      </Suspense>
    </Page>
  );
}

/**
 * The task in the source's reading, once per request (the header's parts and the body read it).
 * Null without a database; `task` null when the latest reading has no such task.
 */
const readTask = cache(async (projectId: string, taskId: string, sourceParam: string | null) => {
  if (!(await dbConfigured())) return null;
  const { project, organization } = await requireProjectScope(projectId);
  const source = parseSourceParam(sourceParam);
  const [inputs, fixes] = await Promise.all([
    loadTasksInputs(project.id, source ? { source } : {}),
    loadTaskFixes(project.id, organization),
  ]);
  return {
    project,
    inputs,
    task: buildTaskDetail(inputs, taskId, { fixes }),
    listHref: withSourceParam(topLevelTasksHref(project.id), sourceParamOf(source)),
  };
});

function readTaskOf({ projectId, taskId, source }: TaskQuery) {
  return readTask(projectId, taskId, source);
}

async function TaskName(ids: TaskQuery) {
  const task = (await readTaskOf(ids))?.task;
  return task ? <TaskTitle task={task} /> : "Task";
}

async function TaskDescription(ids: TaskQuery) {
  return (await readTaskOf(ids))?.task?.description ?? null;
}

async function TaskStatus(ids: TaskQuery) {
  const task = (await readTaskOf(ids))?.task;
  return task ? <TaskStatusBadge status={task.status} className="text-sm" /> : null;
}

async function TaskBody(ids: TaskQuery) {
  const read = await readTaskOf(ids);
  if (!read)
    return (
      <PageBody>
        <DatabaseUnavailableNotice>
          Tasks become available once setup finishes.
        </DatabaseUnavailableNotice>
      </PageBody>
    );
  const { project, inputs, task, listHref } = read;
  const { taskId } = ids;
  if (!task)
    return (
      <TaskGone
        projectId={project.id}
        known={taskNames(inputs.stored, inputs.labels, inputs.names).size > 0}
        reading={inputs.run !== null}
        listHref={listHref}
      />
    );
  const examples = await loadTaskExamples(project.id, task, {}, inputs.names);
  const testRuns = (await taskEvalSetFor(project.id, taskId)).cases
    .filter((row) => row.fixId === null && row.excludedAt === null)
    .map((row) => row.turnId);
  const now = new Date();
  return (
    <TaskView
      projectId={project.id}
      task={task}
      examples={examples}
      testRuns={testRuns}
      now={now}
      scoring={
        <>
          <TaskLiveScoring projectId={project.id} taskId={taskId} now={now} />
          <TaskEvals projectId={project.id} taskId={taskId} />
          <Section
            title="Simulations"
            description="Test fixes on this task's past runs."
            actions={
              <Link
                href={`${topLevelTasksHref(project.id, taskId)}/simulations`}
                className={buttonVariants({ variant: "secondary" })}
              >
                Open simulations
              </Link>
            }
          >
            <p className="text-ui text-fg-muted">
              Edit a fix, add tests, and compare each scorer before and after.
            </p>
          </Section>
        </>
      }
    />
  );
}
