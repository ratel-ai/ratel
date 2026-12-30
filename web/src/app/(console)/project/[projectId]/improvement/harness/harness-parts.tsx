import { notFound } from "next/navigation";
import { cache } from "react";
import { z } from "zod";
import { HarnessHome } from "@/components/console/harness/HarnessHome";
import { HarnessRuns } from "@/components/console/harness/HarnessRuns";
import { HarnessRunView } from "@/components/console/harness/HarnessRunView";
import { MeasureSharesDialog } from "@/components/console/harness/MeasureSharesDialog";
import { PartShare, PartShares } from "@/components/console/harness/PartShares";
import { LearnedPartView, PartView } from "@/components/console/harness/PartView";
import { StartRunDialog } from "@/components/console/harness/StartRunDialog";
import { getProjectScope } from "@/lib/console/scope/project-scope";
import { BASE_URL } from "@/lib/platform/app-config";
import { dbConfigured } from "@/lib/platform/db/request";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";
import { harnessEnabledForProject } from "@/lib/views/harness/gate";
import { loadAgentMap } from "@/lib/views/harness/map-load";
import { isPartId, PART_TITLES } from "@/lib/views/harness/map-model";
import { loadHarnessList, loadHarnessRunPage } from "@/lib/views/harness/page-load";
import { noRunText, runsOfPart } from "@/lib/views/harness/page-model";
import { loadShares } from "@/lib/views/harness/shares";
import { sharesView } from "@/lib/views/harness/shares-view";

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

/** The member of a project may read its captured text, as on the Fixes page. */
const readMap = cache(async (projectId: string) => {
  const { project } = await readScope(projectId);
  return loadAgentMap(project.id, { mayRead: true });
});

const readShares = cache(async (projectId: string) => {
  const { project } = await readScope(projectId);
  return sharesView(project.id, await loadShares(project.id));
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

/** The start of a run of one part. It is absent where no run can improve the part. */
export async function HarnessPartActions({ projectId, part }: PartIds) {
  if (part !== "prompt" && part !== "playbook") return null;
  const [map, { project, canChange, prompts, advice }] = await Promise.all([
    readMap(projectId),
    readList(projectId),
  ]);
  if (!canChange || map.parts.find(({ id }) => id === part)?.blocked) return null;
  return <StartRunDialog projectId={project.id} part={part} prompts={prompts} cost={advice.cost} />;
}

export async function HarnessMapBody({ projectId }: { projectId: string }) {
  const [map, { project, canChange, advice }, shares] = await Promise.all([
    readMap(projectId),
    readList(projectId),
    readShares(projectId),
  ]);
  return (
    <HarnessHome
      map={map}
      advice={advice}
      shares={
        <PartShares
          shares={shares}
          start={
            canChange ? (
              <MeasureSharesDialog
                projectId={project.id}
                again={shares.result !== null}
                limit={shares.limit}
                cost={advice.cost}
              />
            ) : null
          }
        />
      }
    />
  );
}

export async function HarnessHistory({ projectId }: { projectId: string }) {
  const { runs, canChange } = await readList(projectId);
  return <HarnessRuns runs={runs} canStart={canChange} />;
}

type PartIds = { projectId: string; part: string };

/** The title of a part, before any read. An address with no such part is not found. */
export async function HarnessPartName({ projectId, part }: PartIds) {
  await readScope(projectId);
  if (!isPartId(part)) notFound();
  return PART_TITLES[part];
}

/**
 * The parts that a run can improve show the result that waits, or the newest run, as the page of
 * that run does. Each other part has its facts and its open fixes.
 */
export async function HarnessPartBody({ projectId, part }: PartIds) {
  const map = await readMap(projectId);
  const found = map.parts.find(({ id }) => id === part);
  if (!found) notFound();
  const { fixesComplete } = map;
  if (found.id !== "prompt" && found.id !== "playbook") {
    return <PartView part={found} fixesComplete={fixesComplete} />;
  }
  const [{ runs, canChange, advice }, shares] = await Promise.all([
    readList(projectId),
    readShares(projectId),
  ]);
  const { runId, earlier } = runsOfPart(found.id, runs, found.suggestions);
  return (
    <LearnedPartView
      part={found}
      runId={runId}
      noRun={runId ? null : noRunText(found.id)}
      advice={advice.parts[found.id]}
      otherHref={advice.parts.playbook.href}
      share={<PartShare shares={shares} part={found.id} />}
      fixesComplete={fixesComplete}
    >
      {runId ? <HarnessRunBody projectId={projectId} runId={runId} /> : null}
      {earlier.length > 0 ? (
        <HarnessRuns title="Other runs" runs={earlier} canStart={canChange} />
      ) : null}
    </LearnedPartView>
  );
}

type RunIds = { projectId: string; runId: string };

export async function HarnessRunName({ projectId, runId }: RunIds) {
  return (await readRun(projectId, runId)).model.name;
}

export async function HarnessRunBody({ projectId, runId }: RunIds) {
  const [run, { prompts, advice }] = await Promise.all([
    readRun(projectId, runId),
    readList(projectId),
  ]);
  const { part } = run.model;
  return (
    <HarnessRunView
      model={run.model}
      projectId={run.projectId}
      canShip={run.canChange}
      configUrl={`${BASE_URL}/v1/agent-config`}
      newRun={
        part ? (
          <StartRunDialog
            projectId={run.projectId}
            part={part}
            label="Start a new run"
            prompts={prompts}
            cost={advice.cost}
          />
        ) : null
      }
    />
  );
}
