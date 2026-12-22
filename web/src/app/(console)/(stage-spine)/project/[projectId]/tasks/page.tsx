import { Page, PageBody } from "@ratel/design-system/page-header";
import { Skeleton } from "@ratel/design-system/states";
import { cache, Suspense } from "react";
import { RunStepsView } from "@/components/console/run-steps/RunStepsView";
import { LinkSwitch } from "@/components/console/settings/LinkSwitch";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
import { SourcePicker } from "@/components/console/sources/SourcePicker";
import { TasksSkeleton } from "@/components/console/tasks/TasksSkeleton";
import { TASKS_TITLE, TasksHeaderActions, TasksView } from "@/components/console/tasks/TasksView";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { dbConfigured } from "@/lib/platform/db/request";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { loadPageProgress } from "@/lib/views/freshness/page";
import { loadRunSteps } from "@/lib/views/run-steps/load";
import {
  parseSequenceIndex,
  parseTasksView,
  type TasksViewMode,
  tasksHref,
} from "@/lib/views/run-steps/paths";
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

/** The page's address, read inside its Suspense boundaries: the view, the source, the sequence. */
type TasksQuery = {
  projectId: string;
  view: TasksViewMode;
  /** The `source` parameter (FCI-85): one agent or MCP server of the project; null, all of it. */
  source: string | null;
  seq: string | string[] | undefined;
};

/**
 * Tasks at the project level. Owned (ADR-0004): the project comes from the console scope.
 *
 * Two views (ADR-0020): By tools, the tasks, and By steps (`?view=steps`), every turn grouped by
 * all the steps its trace shows.
 *
 * Synchronous: the page draws its header, the view switch and the analysis status in a small
 * Suspense, then the body in its own, so a click shows the header before any read.
 */
export default function TasksPage({ params, searchParams }: TasksPageProps) {
  const query = Promise.all([params, searchParams]).then(
    ([{ projectId }, search]): TasksQuery => ({
      projectId,
      view: parseTasksView(search.view),
      source: sourceParamOf(parseSourceParam(search[SOURCE_PARAM])),
      seq: search.seq,
    }),
  );
  return (
    <Page>
      <ConsoleHeader
        title={TASKS_TITLE}
        actions={
          <Suspense fallback={<Skeleton className="h-8 w-72" />}>
            {query.then((read) => (
              <TasksActions {...read} />
            ))}
          </Suspense>
        }
      />
      <Suspense fallback={<TasksSkeleton topLevel />}>
        {query.then((read) => (
          <TasksBody {...read} />
        ))}
      </Suspense>
    </Page>
  );
}

/** The project, once per request; null without a database. */
const readTasksScope = cache(async (projectId: string) => {
  if (!(await dbConfigured())) return null;
  return requireProjectScope(projectId);
});

/** Where the analysis behind tasks stands, once per request: read beside the other reads. */
const readTasksProgress = cache((projectId: string) => loadPageProgress(projectId, "tasks"));

/** By tools / By steps beside the source picker, then the analysis status. */
async function TasksActions({ projectId, view, source }: TasksQuery) {
  const scope = await readTasksScope(projectId);
  if (!scope) return null;
  const { project } = scope;
  const [progress, sources] = await Promise.all([
    readTasksProgress(project.id),
    loadPickerSources(project.id),
  ]);
  const viewSwitch = (
    <div className="flex items-center gap-2">
      <SourcePicker sources={sources} />
      <LinkSwitch
        label="Tasks by"
        options={[
          {
            href: withSourceParam(tasksHref(project.id, "tools"), source),
            label: "By tools",
            active: view === "tools",
          },
          {
            href: withSourceParam(tasksHref(project.id, "steps"), source),
            label: "By steps",
            active: view === "steps",
          },
        ]}
      />
    </div>
  );
  return <TasksHeaderActions projectId={project.id} progress={progress} viewSwitch={viewSwitch} />;
}

async function TasksBody({ projectId, view, source: sourceParam, seq }: TasksQuery) {
  const scope = await readTasksScope(projectId);
  if (!scope)
    return (
      <PageBody wide>
        <DatabaseUnavailableNotice>
          Tasks become available once setup finishes.
        </DatabaseUnavailableNotice>
      </PageBody>
    );
  const { project, organization } = scope;
  const source = parseSourceParam(sourceParam);
  const [progress, inputs, fixes, steps] = await Promise.all([
    readTasksProgress(project.id),
    loadTasksInputs(project.id, { selfCorrectionsTile: true, ...(source ? { source } : {}) }),
    loadTaskFixes(project.id, organization),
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
  const stepsView = steps ? (
    <RunStepsView
      model={steps}
      now={new Date().toISOString()}
      selected={parseSequenceIndex(seq, steps.state === "ready" ? steps.shapes.length : 0)}
    />
  ) : undefined;
  return (
    <TasksView
      projectId={project.id}
      model={model}
      now={new Date()}
      topLevel
      progress={progress}
      stepsView={stepsView}
    />
  );
}
