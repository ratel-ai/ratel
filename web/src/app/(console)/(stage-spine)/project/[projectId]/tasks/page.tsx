import { Suspense } from "react";
import { RunStepsView } from "@/components/console/run-steps/RunStepsView";
import { LinkSwitch } from "@/components/console/settings/LinkSwitch";
import { SourcePicker } from "@/components/console/sources/SourcePicker";
import { TasksSkeleton } from "@/components/console/tasks/TasksSkeleton";
import { TasksNoDatabase, TasksView } from "@/components/console/tasks/TasksView";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { dbConfigured } from "@/lib/platform/db/request";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { loadPageProgress } from "@/lib/views/freshness/page";
import { loadRunSteps } from "@/lib/views/run-steps/load";
import { parseSequenceIndex, parseTasksView, tasksHref } from "@/lib/views/run-steps/paths";
import { loadPickerSources } from "@/lib/views/sources/load";
import {
  parseSourceParam,
  SOURCE_PARAM,
  sourceParamOf,
  withSourceParam,
} from "@/lib/views/sources/param";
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
 * Two views (ADR-0020): By tools, the tasks, and By steps (`?view=steps`), every turn grouped by
 * all the steps its trace shows.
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
  const view = parseTasksView(search.view);
  // One agent or MCP server of the project (FCI-85); absent, the whole project.
  const source = parseSourceParam(search[SOURCE_PARAM]);
  const sourceParam = sourceParamOf(source);
  const [inputs, fixes, progress, steps, sources] = await Promise.all([
    loadTasksInputs(project.id, { selfCorrectionsTile: true, ...(source ? { source } : {}) }),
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
    loadPickerSources(project.id),
  ]);
  const model = buildTaskList(inputs, { fixes });
  const viewSwitch = (
    <div className="flex items-center gap-2">
      <SourcePicker sources={sources} />
      <LinkSwitch
        label="Tasks by"
        options={[
          {
            href: withSourceParam(tasksHref(project.id, "tools"), sourceParam),
            label: "By tools",
            active: view === "tools",
          },
          {
            href: withSourceParam(tasksHref(project.id, "steps"), sourceParam),
            label: "By steps",
            active: view === "steps",
          },
        ]}
      />
    </div>
  );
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
