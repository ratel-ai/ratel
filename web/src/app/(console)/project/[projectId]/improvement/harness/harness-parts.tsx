import { PageBody } from "@ratel/design-system/page-header";
import { Callout, Skeleton } from "@ratel/design-system/states";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { cache, Suspense } from "react";
import { z } from "zod";
import { HARNESS_DESCRIPTION } from "@/components/console/harness/copy";
import { HarnessChoices } from "@/components/console/harness/HarnessChoices";
import { HarnessRuns } from "@/components/console/harness/HarnessRuns";
import { HarnessRunView } from "@/components/console/harness/HarnessRunView";
import { HarnessSkeleton } from "@/components/console/harness/HarnessSkeletons";
import { HealingSwitch } from "@/components/console/harness/HealingSwitch";
import { LiveQuality } from "@/components/console/harness/LiveQuality";
import { MeasureSharesDialog } from "@/components/console/harness/MeasureSharesDialog";
import { NoRun } from "@/components/console/harness/NoRun";
import { PartShares } from "@/components/console/harness/PartShares";
import { StartRunDialog } from "@/components/console/harness/StartRunDialog";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { fixesCrumbs } from "@/lib/console/crumbs";
import { getProjectScope } from "@/lib/console/scope/project-scope";
import { BASE_URL } from "@/lib/platform/app-config";
import { dbConfigured } from "@/lib/platform/db/request";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";
import { harnessEnabledForProject } from "@/lib/views/harness/gate";
import { runsOfPart } from "@/lib/views/harness/home-model";
import { loadHarnessHome, loadHarnessRunPage } from "@/lib/views/harness/page-load";
import { isPart } from "@/lib/views/harness/parts";
import { harnessHref, harnessPartHref } from "@/lib/views/harness/paths";
import { loadSelfHealing } from "@/lib/views/harness/self-healing";
import { loadShares } from "@/lib/views/harness/shares";
import { sharesView } from "@/lib/views/harness/shares-view";
import type { CandidateKind } from "@/lib/views/harness/types";
import { liveHealingDeps } from "@/lib/views/harness/wiring";

/**
 * The one Harness page (`harness`, ADR-0039). Its three addresses differ only in what is open: the
 * part that needs a person, a part, or one run. The project comes from the console scope, and with
 * the switch off each address is not found and reads nothing. Each read is once per request, so the
 * header and the body share it.
 */

const readHome = cache(async (projectId: string) => {
  if (!(await dbConfigured())) notFound();
  const { project } = await getProjectScope(projectId);
  if (!(await harnessEnabledForProject(project.id))) notFound();
  const [home, isRestricted] = await Promise.all([
    loadHarnessHome(project.id),
    isRestrictedBySupportSession(),
  ]);
  return { project, canChange: !isRestricted, ...home };
});

/** The switch, live quality and the history, one read for both places that show them. */
const readHealing = cache((projectId: string) => loadSelfHealing(projectId, liveHealingDeps()));

/** What an address opens. With no part and no run: the part that needs a person. */
export type HarnessAddress = { projectId: string; part?: string; runId?: string };

/** The header that each address draws first. Only its action waits, for the project. */
export function HarnessHeader({ params }: { params: Promise<HarnessAddress> }) {
  return (
    <ConsoleHeader
      title="Harness"
      crumbs={fixesCrumbs()}
      description={HARNESS_DESCRIPTION}
      actions={
        <Suspense fallback={<Skeleton className="h-8 w-24" />}>
          {params.then(({ projectId }) => (
            <HarnessActions projectId={projectId} />
          ))}
        </Suspense>
      }
    />
  );
}

/** What is under the header, for each address. */
export function HarnessContent({ params }: { params: Promise<HarnessAddress> }) {
  return (
    <PageBody wide>
      <Suspense fallback={<HarnessSkeleton />}>
        {params.then((address) => (
          <HarnessBody {...address} />
        ))}
      </Suspense>
    </PageBody>
  );
}

async function HarnessActions({ projectId }: { projectId: string }) {
  const { project, canChange, prompts, cost, hasTraces } = await readHome(projectId);
  return canChange && hasTraces ? (
    <StartRunDialog projectId={project.id} prompts={prompts} cost={cost.cost} />
  ) : null;
}

async function HarnessBody({ projectId, part: asked, runId: askedRun }: HarnessAddress) {
  const home = await readHome(projectId);
  const { project, canChange, runs, choices, waiting, prompts, cost, promptBlocked } = home;
  // An address of a part that the page had before: skills, the model or the tools.
  if (asked !== undefined && !isPart(asked)) redirect(harnessHref(project.id));
  if (askedRun !== undefined && !z.uuid().safeParse(askedRun).success) notFound();

  const shownPart = asked ?? home.part;
  const runId = askedRun ?? runsOfPart(shownPart, runs, waiting.get(shownPart) ?? null).runId;
  const model = runId ? await loadHarnessRunPage(project.id, runId) : null;
  if (runId && !model) notFound();
  // A run from before a person chose a part can have none.
  const part = askedRun ? (model?.part ?? null) : shownPart;
  const opensWith = part && runsOfPart(part, runs, waiting.get(part) ?? null).runId;
  const blocked = part === "prompt" ? promptBlocked : null;
  const start = (label: string, primary = false) =>
    canChange && part && !blocked ? (
      <StartRunDialog
        projectId={project.id}
        part={part}
        label={label}
        primary={primary}
        prompts={prompts}
        cost={cost.cost}
      />
    ) : null;
  // Newest first: a run after the one that the part opens with is not an older one.
  const isOlder =
    askedRun !== undefined &&
    runs.findIndex(({ id }) => id === opensWith) < runs.findIndex(({ id }) => id === runId);
  const others = runs.filter((run) => run.part === part && run.id !== runId);
  const goesOn = runs.find(({ id, state }) => state.open && id !== runId);
  // A run that only found that there is no prompt has no result: the page says what to do instead.
  const isEmpty = !model || (!askedRun && blocked && !model.prompt && !model.state.open);
  const quality =
    isOlder || !home.hasTraces ? null : (
      <Suspense fallback={null}>
        <HarnessQuality projectId={project.id} />
      </Suspense>
    );
  return (
    <>
      <div className="flex flex-col gap-4">
        <HarnessChoices choices={choices} current={part} />
        {part && home.hasTraces ? (
          <Suspense fallback={<Skeleton className="h-8 w-full" />}>
            <HarnessHealing projectId={project.id} part={part} canChange={canChange} />
          </Suspense>
        ) : null}
      </div>
      {goesOn ? (
        <Notice
          href={goesOn.href}
          link="Open the run"
          title={`A run goes on now: ${goesOn.name}`}
        />
      ) : null}
      {part && isOlder ? (
        <Notice
          href={harnessPartHref(project.id, part)}
          link="Open the newest result"
          title="This is an older run"
        />
      ) : null}
      {isEmpty && part ? (
        <>
          <NoRun
            part={part}
            hasTraces={home.hasTraces}
            blocked={blocked}
            playbookHref={harnessPartHref(project.id, "playbook")}
            start={start("Start a run", true)}
          />
          {quality}
        </>
      ) : model ? (
        <HarnessRunView
          // The switch of the text and the open cases are of one run.
          key={model.id}
          model={model}
          projectId={project.id}
          canShip={canChange}
          configUrl={`${BASE_URL}/v1/agent-config`}
          newRun={start("Start a new run")}
          quality={quality}
          shares={<HarnessShares projectId={project.id} />}
        />
      ) : null}
      {others.length > 0 ? <HarnessRuns runs={others} /> : null}
    </>
  );
}

function Notice({ title, href, link }: { title: string; href: string; link: string }) {
  return (
    <Callout
      title={title}
      action={
        <Link
          href={href}
          className="rounded-md text-ui font-medium text-fg outline-none hover:underline focus-visible:ring-2 focus-visible:ring-focus"
        >
          {link}
        </Link>
      }
    />
  );
}

async function HarnessHealing({
  projectId,
  part,
  canChange,
}: {
  projectId: string;
  part: CandidateKind;
  canChange: boolean;
}) {
  const { settings, status } = await readHealing(projectId);
  return (
    <HealingSwitch
      projectId={projectId}
      part={part}
      settings={settings}
      status={status[part]}
      canChange={canChange}
    />
  );
}

async function HarnessQuality({ projectId }: { projectId: string }) {
  const { chart, history } = await readHealing(projectId);
  return <LiveQuality chart={chart} history={history} />;
}

/** What each part adds to the overall score. It is in a closed part, so the page does not wait for it. */
function HarnessShares({ projectId }: { projectId: string }) {
  return (
    <Suspense fallback={null}>
      <HarnessSharesRead projectId={projectId} />
    </Suspense>
  );
}

async function HarnessSharesRead({ projectId }: { projectId: string }) {
  const [{ canChange, cost }, shares] = await Promise.all([
    readHome(projectId),
    loadShares(projectId),
  ]);
  const view = sharesView(projectId, shares);
  return (
    <PartShares
      shares={view}
      start={
        canChange ? (
          <MeasureSharesDialog
            projectId={projectId}
            again={view.result !== null}
            limit={view.limit}
            cost={cost.measureCost}
          />
        ) : null
      }
    />
  );
}
