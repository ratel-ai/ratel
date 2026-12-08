import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import {
  TASK_SIMULATIONS_DESCRIPTION,
  TASK_SIMULATIONS_TITLE,
} from "@/components/console/tasks/copy";
import { taskSimulationListFor } from "@/lib/views/task-evals/simulation-page";
import { topLevelTasksHref } from "@/lib/views/tasks/paths";
import { simulationPageContext } from "./context";
import { SimulationList } from "./SimulationList";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

export const metadata = { title: "Task simulations" };

export default async function TaskSimulationsPage({
  params,
}: {
  params: Promise<{ projectId: string; taskId: string }>;
}) {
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
