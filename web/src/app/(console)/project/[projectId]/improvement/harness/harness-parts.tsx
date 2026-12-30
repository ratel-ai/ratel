import { notFound } from "next/navigation";
import { cache } from "react";
import { z } from "zod";
import { HarnessRuns } from "@/components/console/harness/HarnessRuns";
import { HarnessRunView } from "@/components/console/harness/HarnessRunView";
import { StartRunDialog } from "@/components/console/harness/StartRunDialog";
import { getProjectScope } from "@/lib/console/scope/project-scope";
import { BASE_URL } from "@/lib/platform/app-config";
import { dbConfigured } from "@/lib/platform/db/request";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";
import { harnessEnabledForProject } from "@/lib/views/harness/gate";
import { loadHarnessList, loadHarnessRunPage } from "@/lib/views/harness/page-load";

/**
 * The server side of the Harness pages (`harness`, ADR-0039): the project comes from the console
 * scope, and with the switch off each page is not found and reads nothing. Each read is once per
 * request, so the header and the body share it.
 */

const readScope = cache(async (projectId: string) => {
  if (!(await dbConfigured())) notFound();
  const { project } = await getProjectScope(projectId);
  if (!(await harnessEnabledForProject(project.id))) notFound();
  return { project, canChange: !(await isRestrictedBySupportSession()) };
});

const readList = cache(async (projectId: string) => {
  const scope = await readScope(projectId);
  return { ...scope, ...(await loadHarnessList(scope.project.id)) };
});

const readRun = cache(async (projectId: string, runId: string) => {
  const { project, canChange } = await readScope(projectId);
  const model = z.uuid().safeParse(runId).success
    ? await loadHarnessRunPage(project.id, runId)
    : null;
  if (!model) notFound();
  return { projectId: project.id, model, canChange };
});

export async function HarnessActions({ projectId }: { projectId: string }) {
  const { project, canChange, prompts, advice } = await readList(projectId);
  return canChange ? (
    <StartRunDialog projectId={project.id} prompts={prompts} cost={advice.cost} />
  ) : null;
}

export async function HarnessListBody({ projectId }: { projectId: string }) {
  const { runs, advice, canChange } = await readList(projectId);
  return <HarnessRuns runs={runs} advice={advice} canStart={canChange} />;
}

type RunIds = { projectId: string; runId: string };

export async function HarnessRunName({ projectId, runId }: RunIds) {
  return (await readRun(projectId, runId)).model.name;
}

export async function HarnessRunBody({ projectId, runId }: RunIds) {
  const run = await readRun(projectId, runId);
  return (
    <HarnessRunView
      model={run.model}
      projectId={run.projectId}
      canShip={run.canChange}
      configUrl={`${BASE_URL}/v1/agent-config`}
    />
  );
}
