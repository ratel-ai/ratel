import { notFound, redirect } from "next/navigation";
import { cache, type ReactNode } from "react";
import { DatasetsList } from "@/components/console/evals/DatasetsList";
import { DatasetActions, DatasetView } from "@/components/console/evals/DatasetView";
import { EvalsList, NewEvalLink } from "@/components/console/evals/EvalsList";
import { EvalActions, EvalView } from "@/components/console/evals/EvalView";
import { NewDatasetDialog } from "@/components/console/evals/NewDatasetDialog";
import { RunView } from "@/components/console/evals/RunView";
import { RunState, runDescription, runTitle } from "@/components/console/evals/run-header";
import { ServersList } from "@/components/console/evals/servers/ServersList";
import { ServerActions, ServerView } from "@/components/console/evals/servers/ServerView";
import { TrialView } from "@/components/console/evals/TrialView";
import { CrumbLink } from "@/components/console/shell/CrumbLink";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
import { FeatureOffNotice } from "@/components/console/shell/FeatureOff";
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
import { evalHref, runHref } from "@/lib/views/evals/paths";
import { loadTrialViews } from "@/lib/views/evals/trial-views";
import { getServer, listServers } from "@/lib/views/mcp-evals/service";
import { mcpEvalDeps } from "@/lib/views/mcp-evals/wiring";
import { playgroundHref } from "@/lib/views/sandboxes/paths";

/**
 * The server side of the Datasets and Evals pages (the `evals` flag). Next renders a page next to
 * its layout, so each page reads the flag again before it loads data: with the flag off it answers
 * 404 and loads nothing (decision `flag-off-page-status`). Each read is scoped to the project.
 *
 * A page draws its header itself and reads in more than one Suspense (a name, the actions, the
 * body): each read here is once per request (React `cache`), and each part below takes plain ids.
 * Without the flag or a database the body says so and the header's data parts draw nothing.
 */

// The Datasets page.

const readDatasets = cache(async (projectId: string) => {
  const context = await pageContext(projectId);
  if ("unavailable" in context) return context;
  const loaded = await span("load_datasets", context.project.id, () =>
    loadDatasetsPage(context.project.id),
  );
  return { ...context, ...loaded };
});

/** "New dataset", for a reader who can edit. */
export async function DatasetsActions({ projectId }: { projectId: string }) {
  const read = await readDatasets(projectId);
  if ("unavailable" in read || !read.canEdit) return null;
  return <NewDatasetDialog projectId={read.model.projectId} tasks={read.tasks} />;
}

export async function DatasetsBody({ projectId }: { projectId: string }) {
  const read = await readDatasets(projectId);
  if ("unavailable" in read) return read.unavailable;
  return <DatasetsList model={read.model} canEdit={read.canEdit} now={new Date().toISOString()} />;
}

// One dataset.

type DatasetIds = { projectId: string; datasetId: string };

const readDataset = cache(async (projectId: string, datasetId: string) => {
  const context = await pageContext(projectId);
  if ("unavailable" in context) return context;
  const [loaded, dialog] = await span("load_dataset", context.project.id, () =>
    Promise.all([loadDatasetPage(context.project.id, datasetId), dialogData(context.project.id)]),
  );
  if (!loaded) notFound();
  return { ...context, model: loaded.model, tasks: dialog.tasks };
});

export async function DatasetName({ projectId, datasetId }: DatasetIds) {
  const read = await readDataset(projectId, datasetId);
  return "unavailable" in read ? "Dataset" : read.model.name;
}

export async function DatasetDescription({ projectId, datasetId }: DatasetIds) {
  const read = await readDataset(projectId, datasetId);
  return "unavailable" in read ? null : read.model.description;
}

export async function DatasetHeaderActions({ projectId, datasetId }: DatasetIds) {
  const read = await readDataset(projectId, datasetId);
  if ("unavailable" in read) return null;
  return <DatasetActions model={read.model} tasks={read.tasks} canEdit={read.canEdit} />;
}

export async function DatasetBody({ projectId, datasetId }: DatasetIds) {
  const read = await readDataset(projectId, datasetId);
  if ("unavailable" in read) return read.unavailable;
  return <DatasetView model={read.model} canEdit={read.canEdit} now={new Date().toISOString()} />;
}

// The Evals page.

const readEvals = cache(async (projectId: string) => {
  const context = await pageContext(projectId);
  if ("unavailable" in context) return context;
  const [loaded, servers] = await span("load_page", context.project.id, () =>
    Promise.all([
      loadEvalsPage(context.project.id),
      listServers(context.project.id, mcpEvalDeps()),
    ]),
  );
  return { ...context, ...loaded, servers };
});

export async function EvalsActions({ projectId }: { projectId: string }) {
  const context = await pageContext(projectId);
  if ("unavailable" in context) return null;
  return <NewEvalLink projectId={context.project.id} canEdit={context.canEdit} />;
}

export async function EvalsBody({ projectId }: { projectId: string }) {
  const read = await readEvals(projectId);
  if ("unavailable" in read) return read.unavailable;
  return (
    <EvalsList model={read.model} dialog={read.dialog} canEdit={read.canEdit}>
      <ServersList projectId={read.project.id} servers={read.servers} />
      {await judgeSettings(read.project.id)}
    </EvalsList>
  );
}

// One MCP server of the code: its evals and all that a run of it uses.

type ServerIds = { projectId: string; serverId: string };

/** The header and the body read the server one time per request. */
const readServer = cache(async (projectId: string, serverId: string) => {
  const context = await pageContext(projectId);
  if ("unavailable" in context) return context;
  const { project, organization } = context;
  const [found, dialog] = await span("load_server", project.id, () =>
    Promise.all([
      getServer(
        { projectId: project.id, organizationId: organization.id },
        serverId,
        mcpEvalDeps(),
        // The page reads them after it shows: DNS can be slow.
        { aliases: "later" },
      ),
      dialogData(project.id),
    ]),
  );
  if (!found.ok) notFound();
  return { ...context, server: found.server, library: dialog.library };
});

export async function ServerName({ projectId, serverId }: ServerIds) {
  const read = await readServer(projectId, serverId);
  return "unavailable" in read ? "MCP server" : read.server.name;
}

export async function ServerDescription({ projectId, serverId }: ServerIds) {
  const read = await readServer(projectId, serverId);
  if ("unavailable" in read) return null;
  const { codeName, repository, entryPoint } = read.server;
  return [
    "MCP server",
    codeName ? `${codeName} in the code` : null,
    repository ?? "no linked repository",
    entryPoint,
  ]
    .filter((part) => part !== null)
    .join(" · ");
}

/** "New eval", after the first eval: before it, the sequence of the setup has the button. */
export async function ServerHeaderActions({ projectId, serverId }: ServerIds) {
  const read = await readServer(projectId, serverId);
  if ("unavailable" in read || !read.canEdit) return null;
  const { project, server, library } = read;
  if (server.problem !== null || server.evals.length === 0 || server.tools.length === 0) {
    return null;
  }
  return <ServerActions projectId={project.id} server={server} library={library} />;
}

export async function ServerBody({ projectId, serverId }: ServerIds) {
  const read = await readServer(projectId, serverId);
  if ("unavailable" in read) return read.unavailable;
  return (
    <ServerView
      projectId={read.project.id}
      server={read.server}
      library={read.library}
      canEdit={read.canEdit}
      isAdmin={read.isAdmin}
      now={new Date().toISOString()}
    />
  );
}

/** The judge settings section of an edition (`EditionUi.EvalJudgeSettings`). Null with none. */
export async function judgeSettings(projectId: string): Promise<ReactNode> {
  const JudgeSettings = (await composition.ui?.())?.EvalJudgeSettings;
  return JudgeSettings ? <JudgeSettings projectId={projectId} /> : null;
}

// One eval.

type EvalIds = { projectId: string; evalId: string };

const readEval = cache(async (projectId: string, evalId: string) => {
  const context = await pageContext(projectId);
  if ("unavailable" in context) return context;
  const loaded = await span("load_eval", context.project.id, () =>
    loadEvalPage(context.project.id, evalId),
  );
  if (!loaded) notFound();
  return { ...context, ...loaded };
});

export async function EvalName({ projectId, evalId }: EvalIds) {
  const read = await readEval(projectId, evalId);
  return "unavailable" in read ? "Eval" : read.model.name;
}

/** "Edit" and "New run", for a reader who can edit. */
export async function EvalHeaderActions({ projectId, evalId }: EvalIds) {
  const read = await readEval(projectId, evalId);
  if ("unavailable" in read || !read.canEdit) return null;
  return (
    <EvalActions
      model={read.model}
      dialog={read.dialog}
      defaults={read.defaults}
      edit={read.definition}
    />
  );
}

export async function EvalBody({ projectId, evalId }: EvalIds) {
  const read = await readEval(projectId, evalId);
  if ("unavailable" in read) return read.unavailable;
  return <EvalView model={read.model} canEdit={read.canEdit} now={new Date().toISOString()} />;
}

// One run. `against`: a run to compare with (the link of a pull request comment).

type RunIds = { projectId: string; evalId: string; runId: string; against: string | null };

const readRun = cache(
  async (projectId: string, evalId: string, runId: string, against: string | null) => {
    const context = await pageContext(projectId);
    if ("unavailable" in context) return context;
    const { project } = context;
    const loaded = await span("load_experiment", project.id, () =>
      loadRunPage(project.id, evalId, runId, { against: against ?? undefined }),
    );
    if (!loaded) notFound();
    return { ...context, ...loaded };
  },
);

function readRunOf({ projectId, evalId, runId, against }: RunIds) {
  return readRun(projectId, evalId, runId, against);
}

/** The crumb to the run's eval, by its name. */
export async function RunEvalCrumb(ids: RunIds) {
  const read = await readRunOf(ids);
  if ("unavailable" in read) return "Eval";
  return <CrumbLink href={evalHref(read.project.id, ids.evalId)}>{read.evalName}</CrumbLink>;
}

export async function RunTitle(ids: RunIds) {
  const read = await readRunOf(ids);
  return "unavailable" in read ? "Run" : runTitle(read.model);
}

export async function RunDescription(ids: RunIds) {
  const read = await readRunOf(ids);
  return "unavailable" in read ? null : runDescription(read.model);
}

export async function RunHeaderState(ids: RunIds) {
  const read = await readRunOf(ids);
  return "unavailable" in read ? null : <RunState model={read.model} />;
}

export async function RunBody(ids: RunIds) {
  const read = await readRunOf(ids);
  if ("unavailable" in read) return read.unavailable;
  // A run of an MCP server has no playground: its trials run no agent of the project.
  const playground =
    read.comparison && read.run.sandboxName !== null
      ? playgroundHref(read.project.id, read.run.sandboxName, read.run)
      : null;
  return (
    <RunView
      model={read.model}
      evalName={read.evalName}
      comparison={read.comparison}
      playgroundHref={playground}
    />
  );
}

// One trial, beside the baseline's.

type TrialIds = { projectId: string; evalId: string; runId: string; trialId: string };

const readTrial = cache(
  async (projectId: string, evalId: string, runId: string, trialId: string) => {
    const context = await pageContext(projectId);
    if ("unavailable" in context) return context;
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
    return { ...context, ...loaded };
  },
);

function readTrialOf({ projectId, evalId, runId, trialId }: TrialIds) {
  return readTrial(projectId, evalId, runId, trialId);
}

/** The crumb to the trial's eval, by its name. */
export async function TrialEvalCrumb(ids: TrialIds) {
  const read = await readTrialOf(ids);
  if ("unavailable" in read) return "Eval";
  return <CrumbLink href={evalHref(read.project.id, ids.evalId)}>{read.pair.evalName}</CrumbLink>;
}

/** The crumb to the trial's run: its address is the page's own. */
export function TrialRunCrumb({ projectId, evalId, runId }: TrialIds) {
  return <CrumbLink href={runHref(projectId, evalId, runId)}>Run</CrumbLink>;
}

export async function TrialTitle(ids: TrialIds) {
  const read = await readTrialOf(ids);
  if ("unavailable" in read) return "Trial";
  return `${read.pair.caseName} · trial ${read.pair.candidate.trial.index + 1}`;
}

export async function TrialBody(ids: TrialIds) {
  const read = await readTrialOf(ids);
  if ("unavailable" in read) return read.unavailable;
  return (
    <TrialView
      projectId={read.project.id}
      evalId={ids.evalId}
      candidate={read.pair.candidate}
      baseline={read.pair.baseline}
      views={read.views}
      baselineViews={read.baselineViews}
    />
  );
}

/** Without the flag or a database: the notice the body shows in place of the page. */
type Unavailable = { unavailable: ReactNode };

type ProjectScope = Awaited<ReturnType<typeof getProjectScope>>;

type PageContext = Pick<ProjectScope, "project" | "organization"> & {
  isAdmin: boolean;
  canEdit: boolean;
};

/**
 * The flag, the database, the session and the project, once per request. Without the flag or a
 * database, the notice the body shows in their place.
 */
const pageContext = cache(async (projectId: string): Promise<Unavailable | PageContext> => {
  if (!(await evalsEnabledForProject(projectId))) {
    if (!showsTurnOnState("evals")) notFound();
    return { unavailable: <FeatureOffNotice flag="evals" /> };
  }
  if (!(await dbConfigured())) {
    return {
      unavailable: (
        <DatabaseUnavailableNotice>
          Evals become available once setup finishes.
        </DatabaseUnavailableNotice>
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
});

function span<T>(operation: string, projectId: string, work: () => Promise<T>): Promise<T> {
  return withFeatureSpan("evals", operation, work, { attributes: { "project.id": projectId } });
}
