import { cache, type ReactNode, Suspense } from "react";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
import { dbConfigured } from "@/lib/platform/db/request";
import { entitled, loadQualityContext, type QualityContext } from "@/lib/views/quality/context";
import { loadDescriptions } from "@/lib/views/quality/load-descriptions";
import { loadExperiments } from "@/lib/views/quality/load-experiments";
import {
  loadMissRows,
  loadQualityEvidence,
  type QualityEvidence,
} from "@/lib/views/quality/load-misses";
import { loadRunState, type QualityRunState } from "@/lib/views/quality/load-suggestions";
import {
  type QualityTab,
  qualityTabHref,
  versusPhrase,
  widerWindow,
  windowLabel,
  windowOptions,
  windowPhrase,
  withParams,
} from "@/lib/views/quality/model";
import { DescriptionsView } from "./DescriptionsView";
import { ExperimentsView } from "./ExperimentsView";
import { RunMenu, WindowMenu } from "./HeaderControls";
import { MissesView } from "./MissesView";
import { HeadlineLine, HeadlinePlaceholder, HeadlineSpace, QualityTabs } from "./QualityFrame";
import { QualityActionsSkeleton } from "./QualitySkeleton";
import { QualityTabsSkeleton } from "./QualityTabsSkeleton";

type SearchParams = Record<string, string | string[] | undefined>;

function single(value: string | string[] | undefined): string | null {
  const first = Array.isArray(value) ? value[0] : value;
  return first ? first : null;
}

/** What a Quality page's route hands its header parts and its body. */
export type QualityRoute = {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<SearchParams>;
};

/**
 * One Quality tab's reads, once per request (React `cache`): the header's parts (the headline,
 * the menus, the tab counts) and the body each ask here, in their own Suspense, for the same
 * reads. Keyed on the route's `searchParams` promise, the same object for every part of a request.
 * Null without a database. The rewrites an analysis drafts live on Descriptions, whose tab counts
 * the ones waiting.
 */
const readQuality = cache(
  async (projectId: string, tab: QualityTab, searchParamsPromise: Promise<SearchParams>) => {
    if (!(await dbConfigured())) return null;
    const searchParams = await searchParamsPromise;
    const context = await loadQualityContext(projectId, tab, searchParams);
    const { project, window } = context;
    const unlocked = context.sources.matchQuality && entitled(context);
    const state = await loadRunState(context);
    const evidence = unlocked
      ? await loadQualityEvidence({ projectId: project.id, window, run: state.run })
      : null;
    const path = qualityTabHref(project.id, tab);
    const experiment = tab === "experiments" ? single(searchParams.experiment) : null;
    const keep: Record<string, string | null> = { experiment };
    return { context, state, evidence, unlocked, path, keep, experiment, searchParams };
  },
);

type QualityPart = { projectId: string; tab: QualityTab; searchParams: Promise<SearchParams> };

/**
 * The header's description: the headline share, when match quality is on and on the plan; else
 * its room, so the header does not move.
 */
export async function QualityHeadline({ projectId, tab, searchParams }: QualityPart) {
  const read = await readQuality(projectId, tab, searchParams);
  if (!read?.unlocked || !read.evidence) return <HeadlineSpace />;
  const { evidence, context } = read;
  return (
    <HeadlineLine
      headline={evidence.headline}
      source={evidence.source}
      windowPhrase={windowPhrase(context.window)}
      versusPhrase={versusPhrase(context.window)}
      cut={evidence.cut ? evidence.readLimit : null}
    />
  );
}

/** The header's actions: the time window and the run menu. */
export async function QualityActions({ projectId, tab, searchParams }: QualityPart) {
  const read = await readQuality(projectId, tab, searchParams);
  if (!read) return null;
  const { context, state, path, keep } = read;
  return (
    <>
      <WindowMenu
        label={windowLabel(context.window)}
        options={windowOptions(path, context.window, keep)}
      />
      {state.menu ? <RunMenu projectId={context.project.id} model={state.menu} /> : null}
    </>
  );
}

/** The header's tabs, each carrying the window, with the misses and the rewrites waiting. */
export async function QualityTabCounts({ projectId, tab, searchParams }: QualityPart) {
  const read = await readQuality(projectId, tab, searchParams);
  if (!read) return null;
  const { context, state, evidence } = read;
  return (
    <QualityTabs
      projectId={context.project.id}
      tabs={context.tabs}
      search={context.search}
      meta={{
        misses: evidence?.missCount,
        descriptions: state.proposals.filter((proposal) => proposal.status === "pending").length,
      }}
    />
  );
}

/**
 * The data parts of a Quality page's header, each in its own small Suspense with a placeholder of
 * its size: the page draws the title and crumbs at once and spreads these into `ConsoleHeader`.
 */
export function qualityHeaderParts(tab: QualityTab, { params, searchParams }: QualityRoute) {
  const part = (Part: (props: QualityPart) => Promise<ReactNode>) =>
    params.then(({ projectId }) => (
      <Part projectId={projectId} tab={tab} searchParams={searchParams} />
    ));
  return {
    description: <Suspense fallback={<HeadlinePlaceholder />}>{part(QualityHeadline)}</Suspense>,
    actions: <Suspense fallback={<QualityActionsSkeleton />}>{part(QualityActions)}</Suspense>,
    tabs: (
      <Suspense fallback={<QualityTabsSkeleton current={tab} />}>{part(QualityTabCounts)}</Suspense>
    ),
  };
}

/** One Quality tab's body; without a database, the notice. */
export async function QualityBody({ projectId, tab, searchParams }: QualityPart) {
  const read = await readQuality(projectId, tab, searchParams);
  if (!read)
    return (
      <DatabaseUnavailableNotice>
        Quality becomes available once setup finishes.
      </DatabaseUnavailableNotice>
    );
  return tabBody({
    tab,
    context: read.context,
    state: read.state,
    evidence: read.evidence,
    unlocked: read.unlocked,
    path: read.path,
    keep: read.keep,
    experiment: read.experiment,
    tool: single(read.searchParams.tool),
  });
}

async function tabBody({
  tab,
  context,
  state,
  evidence,
  unlocked,
  path,
  keep,
  experiment,
  tool,
}: {
  tab: QualityTab;
  context: QualityContext;
  state: QualityRunState;
  evidence: QualityEvidence | null;
  unlocked: boolean;
  path: string;
  keep: Record<string, string | null>;
  experiment: string | null;
  /** Descriptions' `?tool=`: the tool a link asked for. */
  tool: string | null;
}): Promise<ReactNode> {
  const { project, window, search, now, billingHref } = context;
  const analyse = state.menu ? (
    <RunMenu projectId={project.id} model={state.menu} variant="primary" poll={false} />
  ) : null;

  if (tab === "misses") {
    // Names and trace links are read here only, each with its own fallback,
    // so a failure there costs a link, never the headline.
    const rows = evidence
      ? await loadMissRows({ projectId: project.id, evidence, window, proposals: state.proposals })
      : [];
    return (
      <MissesView
        projectId={project.id}
        evidence={evidence}
        rows={rows}
        locked={!unlocked}
        billingHref={billingHref}
        windowPhrase={windowPhrase(window)}
        wider={widerWindow(path, window)}
        analyse={analyse}
        now={now}
      />
    );
  }
  if (tab === "descriptions") {
    const data = unlocked ? await loadDescriptions({ context, state, evidence, tool }) : null;
    return (
      <DescriptionsView
        projectId={project.id}
        evidence={evidence}
        data={data}
        locked={!unlocked}
        billingHref={billingHref}
        analyse={analyse}
        windowPhrase={windowPhrase(window)}
        versusPhrase={versusPhrase(window)}
        now={now}
      />
    );
  }
  const data = await loadExperiments({
    projectId: project.id,
    window,
    windowSearch: search,
    requested: experiment,
  });
  const rowHrefs = Object.fromEntries(
    (data?.rows ?? []).map((row) => [
      row.name,
      row.kind === "ranking"
        ? withParams(path, search, { experiment: row.name })
        : (data?.detailHrefs[row.name] ?? path),
    ]),
  );
  return (
    <ExperimentsView
      projectId={project.id}
      data={data}
      rowHrefs={rowHrefs}
      windowPhrase={windowPhrase(window)}
      wider={widerWindow(path, window, keep)}
      now={now}
    />
  );
}
