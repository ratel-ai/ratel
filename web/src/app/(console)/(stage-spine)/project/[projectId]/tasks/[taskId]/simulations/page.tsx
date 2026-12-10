import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { Suspense } from "react";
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

/** Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once. */
export default function TaskSimulationsPage(props: TaskSimulationsPageProps) {
  return (
    <Suspense fallback={<TaskSimulationsSkeleton />}>
      <TaskSimulationsPageContent {...props} />
    </Suspense>
  );
}

async function TaskSimulationsPageContent({ params }: TaskSimulationsPageProps) {
  const { projectId, taskId } = await params;
  const { project, task, fixes } = await simulationPageContext(projectId, taskId);
  const rows = await taskSimulationListFor(project.id, taskId, fixes);
  return (
    <Page>
      <PageHeader
        title={TASK_SIMULATIONS_TITLE}
        crumbs={[{ label: task.name, href: topLevelTasksHref(project.id, taskId) }]}
        description={TASK_SIMULATIONS_DESCRIPTION}
      />
      <PageBody wide>
        <SimulationList projectId={project.id} taskId={taskId} rows={rows} />
      </PageBody>
    </Page>
  );
}
