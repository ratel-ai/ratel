import { notFound } from "next/navigation";
import { cache } from "react";
import { z } from "zod";
import { HarnessRuns } from "@/components/console/harness/HarnessRuns";
import { HarnessRunView } from "@/components/console/harness/HarnessRunView";
import { StartRunDialog } from "@/components/console/harness/StartRunDialog";
import { getProjectScope } from "@/lib/console/scope/project-scope";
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
  return { project, canStart: !(await isRestrictedBySupportSession()) };
});

const readList = cache(async (projectId: string) => {
  const scope = await readScope(projectId);
  return { ...scope, ...(await loadHarnessList(scope.project.id)) };
});

const readRun = cache(async (projectId: string, runId: string) => {
  const { project } = await readScope(projectId);
  const model = z.uuid().safeParse(runId).success
    ? await loadHarnessRunPage(project.id, runId)
    : null;
  if (!model) notFound();
  return model;
});

export async function HarnessActions({ projectId }: { projectId: string }) {
  const { project, canStart, prompts } = await readList(projectId);
  return canStart ? <StartRunDialog projectId={project.id} prompts={prompts} /> : null;
}

export async function HarnessListBody({ projectId }: { projectId: string }) {
  const { runs, canStart } = await readList(projectId);
  return <HarnessRuns runs={runs} canStart={canStart} />;
}

type RunIds = { projectId: string; runId: string };

export async function HarnessRunName({ projectId, runId }: RunIds) {
  return (await readRun(projectId, runId)).name;
}

export async function HarnessRunBody({ projectId, runId }: RunIds) {
  return <HarnessRunView model={await readRun(projectId, runId)} />;
}
