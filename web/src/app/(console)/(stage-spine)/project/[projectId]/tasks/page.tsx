import { Suspense } from "react";
import { RunStepsView } from "@/components/console/run-steps/RunStepsView";
import { LinkSwitch } from "@/components/console/settings/LinkSwitch";
import { TasksSkeleton } from "@/components/console/tasks/TasksSkeleton";
import { TasksNoDatabase, TasksView } from "@/components/console/tasks/TasksView";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { dbConfigured } from "@/lib/platform/db/request";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { runStepsOn } from "@/lib/platform/run-steps-flag";
import { loadPageProgress } from "@/lib/views/freshness/page";
import { loadRunSteps } from "@/lib/views/run-steps/load";
import { parseSequenceIndex, parseTasksView, tasksHref } from "@/lib/views/run-steps/paths";
import { buildTaskList } from "@/lib/views/tasks/model";
import { loadTaskFixes, loadTasksInputs } from "@/lib/views/tasks/page-model";

export const metadata = { title: "Tasks" };

type TasksPageProps = {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/**
 * Tasks at the project level. Owned (ADR-0004): the project comes from the console scope.
 *
 * With `runSteps` on (ADR-0020) the page has two views: By tools, the tasks as before, and By
 * steps (`?view=steps`), every turn grouped by all the steps its trace shows. Off, no switch: the
 * page is the one before.
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function TasksPage(props: TasksPageProps) {
  return (
    <Suspense fallback={<TasksSkeleton topLevel />}>
      <TasksPageContent {...props} />
    </Suspense>
  );
}

async function TasksPageContent({ params, searchParams }: TasksPageProps) {
  if (!(await dbConfigured())) return <TasksNoDatabase />;
  const { projectId } = await params;
  const { project, organization } = await requireProjectScope(projectId);
  const search = await searchParams;
  const stepsOn = await runStepsOn({ projectId: project.id, organizationId: organization.id });
  const view = parseTasksView(search.view, stepsOn);
  const [inputs, fixes, progress, steps] = await Promise.all([
    loadTasksInputs(project.id, { selfCorrectionsTile: true }),
    loadTaskFixes(project.id, organization),
    loadPageProgress(project.id, "tasks"),
    view === "steps"
      ? loadOrFallback({
          operation: "tasks_run_steps",
          distinctId: `project:${project.id}`,
          fallback: { state: "unavailable" as const, projectId: project.id },
          load: () => loadRunSteps(project.id),
        })
      : Promise.resolve(null),
  ]);
  const model = buildTaskList(inputs, { fixes });
  const viewSwitch = stepsOn ? (
    <LinkSwitch
      label="Tasks by"
      options={[
        { href: tasksHref(project.id, "tools"), label: "By tools", active: view === "tools" },
        { href: tasksHref(project.id, "steps"), label: "By steps", active: view === "steps" },
      ]}
    />
  ) : undefined;
  const stepsView = steps ? (
    <RunStepsView
      model={steps}
      now={new Date().toISOString()}
      selected={parseSequenceIndex(search.seq, steps.state === "ready" ? steps.shapes.length : 0)}
    />
  ) : undefined;
  return (
    <TasksView
      projectId={project.id}
      model={model}
      now={new Date()}
      topLevel
      progress={progress}
      viewSwitch={viewSwitch}
      stepsView={stepsView}
    />
  );
}
