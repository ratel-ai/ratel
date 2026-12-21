import { Page, PageBody } from "@ratel/design-system/page-header";
import { TextPlaceholder } from "@ratel/design-system/states";
import { Suspense } from "react";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { CrumbLink } from "@/components/console/shell/CrumbLink";
import {
  TASK_SIMULATIONS_DESCRIPTION,
  TASK_SIMULATIONS_TITLE,
} from "@/components/console/tasks/copy";
import { TaskSimulationsSkeleton } from "@/components/console/tasks/TasksSkeleton";
import { taskSimulationListFor } from "@/lib/views/task-evals/simulation-page";
import { topLevelTasksHref } from "@/lib/views/tasks/paths";
import { simulationPageContext } from "./context";
import { SimulationList } from "./SimulationList";

export const metadata = { title: "Task simulations" };

type TaskSimulationsPageProps = {
  params: Promise<{ projectId: string; taskId: string }>;
};

type TaskIds = { projectId: string; taskId: string };

/**
 * A task's simulations.
 *
 * Synchronous: the header (the title and the line at once, the crumb to the task in a small
 * Suspense) and the body in its own, so a click shows the header before any read.
 */
export default function TaskSimulationsPage({ params }: TaskSimulationsPageProps) {
  return (
    <Page>
      <ConsoleHeader
        title={TASK_SIMULATIONS_TITLE}
        crumbs={[
          {
            label: (
              <Suspense fallback={<TextPlaceholder className="w-40" />}>
                {params.then((ids) => (
                  <TaskCrumb {...ids} />
                ))}
              </Suspense>
            ),
          },
        ]}
        description={TASK_SIMULATIONS_DESCRIPTION}
      />
      <PageBody wide>
        <Suspense fallback={<TaskSimulationsSkeleton />}>
          {params.then((ids) => (
            <SimulationsBody {...ids} />
          ))}
        </Suspense>
      </PageBody>
    </Page>
  );
}

/** The crumb to the task, by its name. */
async function TaskCrumb({ projectId, taskId }: TaskIds) {
  const { project, task } = await simulationPageContext(projectId, taskId);
  return <CrumbLink href={topLevelTasksHref(project.id, taskId)}>{task.name}</CrumbLink>;
}

async function SimulationsBody({ projectId, taskId }: TaskIds) {
  const { project, fixes } = await simulationPageContext(projectId, taskId);
  const rows = await taskSimulationListFor(project.id, taskId, fixes);
  return <SimulationList projectId={project.id} taskId={taskId} rows={rows} />;
}
