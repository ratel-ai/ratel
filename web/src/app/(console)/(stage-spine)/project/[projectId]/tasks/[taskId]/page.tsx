import { buttonVariants } from "@ratel/design-system/button-variants";
import { Section } from "@ratel/design-system/section";
import Link from "next/link";
import { Suspense } from "react";
import { TaskEvals } from "@/app/(console)/(stage-spine)/project/[projectId]/tasks/[taskId]/TaskEvals";
import { TaskLiveScoring } from "@/app/(console)/(stage-spine)/project/[projectId]/tasks/[taskId]/TaskScoring";
import { TaskGone } from "@/components/console/tasks/TaskGone";
import { TaskSkeleton } from "@/components/console/tasks/TasksSkeleton";
import { TasksNoDatabase } from "@/components/console/tasks/TasksView";
import { TaskView } from "@/components/console/tasks/TaskView";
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

/**
 * Reuse the current task detail and keep its session routes. Owned (ADR-0004): the project comes
 * from the console scope; the stage spine and session replay are the env flags.
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function TaskPage(props: TaskPageProps) {
  return (
    <Suspense fallback={<TaskSkeleton />}>
      <TaskPageContent {...props} />
    </Suspense>
  );
}

async function TaskPageContent({ params, searchParams }: TaskPageProps) {
  if (!(await dbConfigured())) return <TasksNoDatabase />;
  const { projectId, taskId } = await params;
  const { project, organization } = await requireProjectScope(projectId);
  // The source chosen on the Tasks list (FCI-85): the task's runs and figures are that source's.
  const source = parseSourceParam((await searchParams)[SOURCE_PARAM]);
  const [inputs, fixes] = await Promise.all([
    loadTasksInputs(project.id, source ? { source } : {}),
    loadTaskFixes(project.id, organization),
  ]);
  const task = buildTaskDetail(inputs, taskId, { fixes });
  const listHref = withSourceParam(topLevelTasksHref(project.id), sourceParamOf(source));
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
      listHref={listHref}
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
