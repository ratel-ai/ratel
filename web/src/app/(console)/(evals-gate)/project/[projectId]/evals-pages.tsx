import { notFound, redirect } from "next/navigation";
import type { ReactNode } from "react";
import { DatasetsList } from "@/components/console/evals/DatasetsList";
import { DatasetView } from "@/components/console/evals/DatasetView";
import { EvalsList } from "@/components/console/evals/EvalsList";
import { EvalView } from "@/components/console/evals/EvalView";
import { RunView } from "@/components/console/evals/RunView";
import { ServersList } from "@/components/console/evals/servers/ServersList";
import { ServerView } from "@/components/console/evals/servers/ServerView";
import { TrialView } from "@/components/console/evals/TrialView";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { FeatureOff } from "@/components/console/shell/FeatureOff";
import { composition } from "@/lib/composition/ports";
import { getProjectScope } from "@/lib/console/scope/project-scope";
import { withFeatureSpan } from "@/lib/contracts/feature-spans";
import { dbConfigured } from "@/lib/platform/db/request";
import { showsTurnOnState } from "@/lib/platform/experimental-features";
import { getSessionContext } from "@/lib/platform/session";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";
import { evalsEnabledForProject } from "@/lib/views/evals/gate";
import {
  dialogData,
  loadDatasetPage,
  loadDatasetsPage,
  loadEvalPage,
  loadEvalsPage,
  loadRunPage,
  loadTrialPair,
} from "@/lib/views/evals/pages-load";
import { loadTrialViews } from "@/lib/views/evals/trial-views";
import { getServer, listServers } from "@/lib/views/mcp-evals/service";
import { mcpEvalDeps } from "@/lib/views/mcp-evals/wiring";
import { playgroundHref } from "@/lib/views/sandboxes/paths";

/**
 * The server side of the Datasets and Evals pages (the `evals` flag). Next renders a page next to
 * its layout, so each page reads the flag again before it loads data: with the flag off it answers
 * 404 and loads nothing (decision `flag-off-page-status`). Each read is scoped to the project.
 */

export async function datasetsPage(projectId: string): Promise<ReactNode> {
  const context = await pageContext(projectId);
  if ("unavailable" in context) return context.unavailable;
  const { project, canEdit } = context;
  const { model, tasks } = await span("load_datasets", project.id, () =>
    loadDatasetsPage(project.id),
  );
  return (
    <DatasetsList model={model} tasks={tasks} canEdit={canEdit} now={new Date().toISOString()} />
  );
}

export async function datasetPage(projectId: string, datasetId: string): Promise<ReactNode> {
  const context = await pageContext(projectId);
  if ("unavailable" in context) return context.unavailable;
  const { project, canEdit } = context;
  const [loaded, dialog] = await span("load_dataset", project.id, () =>
    Promise.all([loadDatasetPage(project.id, datasetId), dialogData(project.id)]),
  );
  if (!loaded) notFound();
  return (
    <DatasetView
      model={loaded.model}
      tasks={dialog.tasks}
      canEdit={canEdit}
      now={new Date().toISOString()}
    />
  );
}

export async function evalsPage(projectId: string, openNew: boolean): Promise<ReactNode> {
  const context = await pageContext(projectId);
  if ("unavailable" in context) return context.unavailable;
  const { project, canEdit } = context;
  const [{ model, dialog }, servers] = await span("load_page", project.id, () =>
    Promise.all([loadEvalsPage(project.id), listServers(project.id, mcpEvalDeps())]),
  );
  return (
    <EvalsList model={model} dialog={dialog} canEdit={canEdit} openNew={openNew && canEdit}>
      <ServersList projectId={project.id} servers={servers} />
      {await judgeSettings(project.id)}
    </EvalsList>
  );
}

/** One MCP server of the code: its evals and all that a run of it uses. */
export async function serverPage(projectId: string, serverId: string): Promise<ReactNode> {
  const context = await pageContext(projectId);
  if ("unavailable" in context) return context.unavailable;
  const { project, organization, canEdit, isAdmin } = context;
  const [found, dialog] = await span("load_server", project.id, () =>
    Promise.all([
      getServer(
        { projectId: project.id, organizationId: organization.id },
        serverId,
        mcpEvalDeps(),
      ),
      dialogData(project.id),
    ]),
  );
  if (!found.ok) notFound();
  return (
    <ServerView
      projectId={project.id}
      server={found.server}
      dialog={dialog}
      canEdit={canEdit}
      isAdmin={isAdmin}
      now={new Date().toISOString()}
    />
  );
}

/** The judge settings section of an edition (`EditionUi.EvalJudgeSettings`). Null with none. */
export async function judgeSettings(projectId: string): Promise<ReactNode> {
  const JudgeSettings = (await composition.ui?.())?.EvalJudgeSettings;
  return JudgeSettings ? <JudgeSettings projectId={projectId} /> : null;
}

export async function evalPage(projectId: string, evalId: string): Promise<ReactNode> {
  const context = await pageContext(projectId);
  if ("unavailable" in context) return context.unavailable;
  const { project, canEdit } = context;
  const loaded = await span("load_eval", project.id, () => loadEvalPage(project.id, evalId));
  if (!loaded) notFound();
  return (
    <EvalView
      model={loaded.model}
      dialog={loaded.dialog}
      defaults={loaded.defaults}
      edit={loaded.definition}
      canEdit={canEdit}
      now={new Date().toISOString()}
    />
  );
}

/** `against`: a run to compare with (the link of a pull request comment). */
export async function runPage(
  projectId: string,
  evalId: string,
  runId: string,
  against: string | null = null,
): Promise<ReactNode> {
  const context = await pageContext(projectId);
  if ("unavailable" in context) return context.unavailable;
  const { project } = context;
  const loaded = await span("load_experiment", project.id, () =>
    loadRunPage(project.id, evalId, runId, { against: against ?? undefined }),
  );
  if (!loaded) notFound();
  // A run of an MCP server has no playground: its trials run no agent of the project.
  const playground =
    loaded.comparison && loaded.run.sandboxName !== null
      ? playgroundHref(project.id, loaded.run.sandboxName, loaded.run)
      : null;
  return (
    <RunView
      model={loaded.model}
      evalName={loaded.evalName}
      comparison={loaded.comparison}
      playgroundHref={playground}
    />
  );
}

export async function trialPage(
  projectId: string,
  evalId: string,
  runId: string,
  trialId: string,
): Promise<ReactNode> {
  const context = await pageContext(projectId);
  if ("unavailable" in context) return context.unavailable;
  const { project } = context;
  const loaded = await span("load_trial", project.id, async () => {
    const pair = await loadTrialPair(project.id, evalId, runId, trialId);
    if (!pair) return null;
    const tracesHref = `/project/${project.id}/traces`;
    const [views, baselineViews] = await Promise.all([
      loadTrialViews(project.id, pair.candidate.trial.traceId, tracesHref),
      pair.baseline ? loadTrialViews(project.id, pair.baseline.trial.traceId, tracesHref) : null,
    ]);
    return { pair, views, baselineViews };
  });
  if (!loaded) notFound();
  return (
    <TrialView
      projectId={project.id}
      evalId={evalId}
      {...loaded.pair}
      views={loaded.views}
      baselineViews={loaded.baselineViews}
    />
  );
}

async function pageContext(projectId: string) {
  if (!(await evalsEnabledForProject(projectId))) {
    if (!showsTurnOnState("evals")) notFound();
    return { unavailable: <FeatureOff flag="evals" title="Evals" /> };
  }
  if (!(await dbConfigured())) {
    return {
      unavailable: (
        <DatabaseUnavailable title="Evals">
          Evals become available once setup finishes.
        </DatabaseUnavailable>
      ),
    };
  }
  if (!(await getSessionContext())) redirect("/");
  const { project, organization, role } = await getProjectScope(projectId);
  return {
    project,
    organization,
    isAdmin: role === "admin",
    canEdit: !(await isRestrictedBySupportSession()),
  };
}

function span<T>(operation: string, projectId: string, work: () => Promise<T>): Promise<T> {
  return withFeatureSpan("evals", operation, work, { attributes: { "project.id": projectId } });
}
