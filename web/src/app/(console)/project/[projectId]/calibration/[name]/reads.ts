import { notFound } from "next/navigation";
import { cache } from "react";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { dbConfigured } from "@/lib/platform/db/request";
import { withStatementTimeout } from "@/lib/platform/db/statement-timeout";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { createCalibrationQueries } from "@/lib/synthesis/experiments/calibration-queries";
import { createCalibrationService } from "@/lib/synthesis/experiments/calibration-service";
import type {
  ExperimentCalibrationSummary,
  RankingCalibrationView,
  SelectionDetail,
} from "@/lib/synthesis/experiments/calibration-types";
import type { ExperimentKind } from "@/lib/synthesis/experiments/ranking";
import { buildSelectionRankingView } from "@/lib/synthesis/experiments/selection-view";
import {
  calibrationDetailPath,
  calibrationMismatchesPath,
  comparisonSearchParams,
  resolveComparisonBrowserView,
  singleSearchParam,
} from "@/lib/synthesis/traces/calibration-view";
import { getSelectionDetail } from "@/lib/synthesis/traces/experiment-calibration-queries";
import { experimentNameFromPathSegment } from "@/lib/synthesis/traces/experiment-view";
import {
  resolveTraceListView,
  type TraceListSearchParams,
  type TraceListView,
} from "@/lib/synthesis/traces/view";
import { loadExperimentComparison } from "./content";

/**
 * The calibration pages' reads, once per request (React `cache`): each page reads in more than one
 * Suspense (the header's data parts and the body), and each asks here for the same rows. The
 * experiment's name and a selection's id come from the address, so the header draws them without
 * a read. Called with the route's resolved params and query, the same objects in every boundary.
 */

/** The range a calibration page carries in its links: the project and the window. */
export function rangeParams(projectSlug: string, view: TraceListView): URLSearchParams {
  const search = new URLSearchParams({ project: projectSlug, range: view.range.preset });
  if (view.range.preset === "custom") {
    search.set("from", view.range.from);
    search.set("to", view.range.to);
  }
  return search;
}

/** The project and the window a page reads, or null without a database. */
export const readCalibrationScope = cache(
  async (projectId: string, query: TraceListSearchParams) => {
    if (!(await dbConfigured())) return null;
    const { project } = await requireProjectScope(projectId);
    const view = resolveTraceListView({ ...query, project: project.slug });
    const basePath = `/project/${project.id}/calibration`;
    return { project, view, basePath, range: rangeParams(project.slug, view) };
  },
);

/**
 * One experiment: the ranking-shadow layout when it has comparison records (or `?view=ranking`),
 * else the span-aggregate comparison. Null without a database; not found without either.
 */
export const readCalibrationDetail = cache(
  async (projectId: string, nameSegment: string, query: TraceListSearchParams) => {
    const scope = await readCalibrationScope(projectId, query);
    if (!scope) return null;
    const { project, view } = scope;
    const name = experimentNameFromPathSegment(nameSegment);
    const window = { since: view.range.since, until: view.range.until };
    if ((await resolveKind(query, project.id, name, window)) === "ranking-shadow") {
      const calibration = await loadOrFallback({
        operation: "calibration_ranking_view",
        distinctId: `project:${project.id}`,
        fallback: null as RankingCalibrationView | null,
        load: () =>
          withStatementTimeout((db) =>
            createCalibrationService(createCalibrationQueries(db)).getRankingCalibration(
              project.id,
              name,
              window,
              { limit: 1 },
            ),
          ),
      });
      if (calibration) return { ...scope, name, kind: "ranking" as const, calibration };
    }
    const comparison = await loadExperimentComparison(project.id, name, window);
    if (!comparison) notFound();
    return { ...scope, name, kind: "generic" as const, comparison };
  },
);

/** `?view=` overrides detection so either layout stays reachable. */
async function resolveKind(
  query: TraceListSearchParams,
  projectId: string,
  name: string,
  window: { since: Date; until: Date },
): Promise<ExperimentKind> {
  const override = singleSearchParam(query.view);
  if (override === "generic") return "generic";
  if (override === "ranking") return "ranking-shadow";
  const summaries = await loadOrFallback({
    operation: "calibration_kind_detection",
    distinctId: `project:${projectId}`,
    fallback: new Map<string, ExperimentCalibrationSummary>(),
    load: () =>
      withStatementTimeout((db) =>
        createCalibrationService(createCalibrationQueries(db)).resolveCalibrationSummaries(
          projectId,
          [name],
          window,
        ),
      ),
  });
  return summaries.get(name)?.kind ?? "generic";
}

function comparisonSearch(query: TraceListSearchParams) {
  return {
    comparisons: singleSearchParam(query.comparisons),
    comparisonMatch: singleSearchParam(query.comparisonMatch),
    comparisonPage: singleSearchParam(query.comparisonPage),
    comparisonPageSize: singleSearchParam(query.comparisonPageSize),
  };
}

/** Back to the experiment, on the same window: the mismatch browser's back link. */
export const readMismatchesBack = cache(
  async (projectId: string, nameSegment: string, query: TraceListSearchParams) => {
    const scope = await readCalibrationScope(projectId, query);
    if (!scope) notFound();
    const name = experimentNameFromPathSegment(nameSegment);
    return `${calibrationDetailPath(scope.basePath, name)}?${scope.range.toString()}`;
  },
);

/** The mismatch browser's page of comparisons. Not found without a database or a calibration. */
export const readMismatches = cache(
  async (projectId: string, nameSegment: string, query: TraceListSearchParams) => {
    const scope = await readCalibrationScope(projectId, query);
    if (!scope) notFound();
    const { project, view } = scope;
    const name = experimentNameFromPathSegment(nameSegment);
    const search = comparisonSearch(query);
    const comparisonView = resolveComparisonBrowserView(search);
    const calibration = await loadOrFallback({
      operation: "calibration_mismatches_view",
      distinctId: `project:${project.id}`,
      fallback: null as RankingCalibrationView | null,
      load: () =>
        withStatementTimeout((db) =>
          createCalibrationService(createCalibrationQueries(db)).getRankingCalibration(
            project.id,
            name,
            { since: view.range.since, until: view.range.until },
            {
              selection: comparisonView.selection,
              limit: comparisonView.pageSize,
              offset: comparisonView.offset,
            },
          ),
        ),
    });
    if (!calibration) notFound();
    const boundedView = resolveComparisonBrowserView(search, calibration.filteredComparisonCount);
    return { ...scope, name, calibration, boundedView };
  },
);

/**
 * Back to the mismatch browser, with its filter and page, so the inspector returns to the exact
 * list the row was opened from.
 */
export const readSelectionBack = cache(
  async (projectId: string, nameSegment: string, query: TraceListSearchParams) => {
    const scope = await readCalibrationScope(projectId, query);
    if (!scope) notFound();
    const name = experimentNameFromPathSegment(nameSegment);
    return `${calibrationMismatchesPath(scope.basePath, name)}?${comparisonSearchParams(
      new URLSearchParams(scope.range),
      resolveComparisonBrowserView(comparisonSearch(query)),
    ).toString()}`;
  },
);

/** One selection's records and its ranking. Not found without a database or the selection. */
export const readSelection = cache(
  async (projectId: string, selectionId: string, query: TraceListSearchParams) => {
    const scope = await readCalibrationScope(projectId, query);
    if (!scope) notFound();
    const { project } = scope;
    const detail = await loadOrFallback({
      operation: "calibration_selection_detail",
      distinctId: `project:${project.id}`,
      fallback: null as SelectionDetail | null,
      load: () =>
        withStatementTimeout((db) =>
          // Next has already decoded the dynamic param once.
          getSelectionDetail(project.id, selectionId, db),
        ),
    });
    if (!detail) notFound();
    return { ...scope, detail, ranking: buildSelectionRankingView(detail.records) };
  },
);
