import { Page, PageBody } from "@ratel/design-system/page-header";
import { TextPlaceholder } from "@ratel/design-system/states";
import { notFound } from "next/navigation";
import { cache, Suspense } from "react";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { CrumbLink } from "@/components/console/shell/CrumbLink";
import { TaskSimulationSkeleton } from "@/components/console/tasks/TasksSkeleton";
import { fixIdFromSegment } from "@/lib/views/eval-gate/view";
import { findFix } from "@/lib/views/fixes/select";
import { taskSimulationDetailFor } from "@/lib/views/task-evals/simulation-page";
import { simulationPageContext } from "../context";
import { SimulationDetail } from "../SimulationDetail";

export const metadata = { title: "Task simulation" };

type TaskSimulationPageProps = {
  params: Promise<{ projectId: string; taskId: string; fixId: string }>;
};

type SimulationIds = { projectId: string; taskId: string; fixId: string };

/**
 * One fix simulated on a task's past runs.
 *
 * Synchronous: the header (the crumb to Simulations; the fix's name and title each in a small
 * Suspense) and the body in its own, so a click shows the header before any read.
 */
export default function TaskSimulationPage({ params }: TaskSimulationPageProps) {
  return (
    <Page>
      <ConsoleHeader
        title={
          <Suspense fallback={<TextPlaceholder className="w-48" />}>
            {params.then((ids) => (
              <FixShort {...ids} />
            ))}
          </Suspense>
        }
        crumbs={[
          {
            label: (
              <Suspense fallback="Simulations">
                {params.then(({ projectId, taskId }) => (
                  <CrumbLink
                    href={`/project/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}/simulations`}
                  >
                    Simulations
                  </CrumbLink>
                ))}
              </Suspense>
            ),
          },
        ]}
        description={
          <Suspense fallback={<TextPlaceholder className="w-80" />}>
            {params.then((ids) => (
              <FixTitle {...ids} />
            ))}
          </Suspense>
        }
      />
      <PageBody>
        <Suspense fallback={<TaskSimulationSkeleton />}>
          {params.then((ids) => (
            <SimulationBody {...ids} />
          ))}
        </Suspense>
      </PageBody>
    </Page>
  );
}

/** The task's context and the fix simulated on it, once per request; not found for another fix. */
const readSimulation = cache(async (projectId: string, taskId: string, fixId: string) => {
  const { project, fixes } = await simulationPageContext(projectId, taskId);
  const fix = findFix(fixes, fixIdFromSegment(fixId));
  if (!fix || !fix.subject.tasks.some((task) => task.id === taskId)) notFound();
  return { project, fix };
});

async function FixShort({ projectId, taskId, fixId }: SimulationIds) {
  return (await readSimulation(projectId, taskId, fixId)).fix.short;
}

async function FixTitle({ projectId, taskId, fixId }: SimulationIds) {
  return (await readSimulation(projectId, taskId, fixId)).fix.title;
}

async function SimulationBody({ projectId, taskId, fixId }: SimulationIds) {
  const { project, fix } = await readSimulation(projectId, taskId, fixId);
  const model = await taskSimulationDetailFor(project.id, taskId, fix);
  return <SimulationDetail model={model} />;
}
