import { Page } from "@ratel/design-system/page-header";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import {
  PLAYGROUND_DESCRIPTION,
  PLAYGROUND_TITLE,
  PlaygroundSkeleton,
} from "@/components/console/playground/PlaygroundSkeleton";
import { PlaygroundWorkbench } from "@/components/console/playground/PlaygroundWorkbench";
import { requireProjectScope } from "@/components/console/settings/project-scope";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { composition } from "@/lib/composition/ports";
import { catalogCrumbs } from "@/lib/console/crumbs";
import { dbConfigured } from "@/lib/platform/db/request";
import { withStatementTimeout } from "@/lib/platform/db/statement-timeout";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import type { SelectionDetail } from "@/lib/synthesis/experiments/calibration-types";
import {
  buildSelectionRankingView,
  selectionQuery,
} from "@/lib/synthesis/experiments/selection-view";
import type { RecordedArm } from "@/lib/synthesis/playground/calibration-compare";
import { loadBench } from "@/lib/synthesis/playground/catalog";
import { embeddingsConfigured } from "@/lib/synthesis/playground/embed";
import { loadSuggestedPrompts, type SuggestedPrompt } from "@/lib/synthesis/playground/prompts";
import { getSelectionDetail } from "@/lib/synthesis/traces/experiment-calibration-queries";

export const metadata = { title: "Test a search" };

type SearchParams = {
  q?: string | string[];
  /** A recorded selection to carry in as context. */
  selection?: string | string[];
  experiment?: string | string[];
  /** `kind:id` of the tool or skill the reader expects first. */
  expect?: string | string[];
  /** `list` or `compare`, when the reader chose one. */
  view?: string | string[];
};

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** Telemetry window the prompt picker draws from: the last 30 days. */
function suggestionWindow(): { since: Date; until: Date } {
  const until = new Date();
  return { since: new Date(until.getTime() - 30 * 24 * 60 * 60 * 1000), until };
}

type TestSearchPageProps = {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<SearchParams>;
};

/**
 * Catalog › Test a search (the route keeps its old name, `playground`): search this project's
 * live catalog with the SDK's own engine, and test rewritten descriptions before saving them.
 * Arriving from an experiment carries that search's ask and both variants' recorded results in.
 *
 * Synchronous: the page draws its header, then the workbench in a Suspense, so a click shows the
 * header before any read.
 */
export default function TestSearchPage({ params, searchParams }: TestSearchPageProps) {
  return (
    <Page>
      <ConsoleHeader
        crumbs={catalogCrumbs()}
        title={PLAYGROUND_TITLE}
        description={PLAYGROUND_DESCRIPTION}
      />
      <Suspense fallback={<PlaygroundSkeleton />}>
        {Promise.all([params, searchParams]).then(([{ projectId }, query]) => (
          <TestSearchPageContent projectId={projectId} query={query} />
        ))}
      </Suspense>
    </Page>
  );
}

async function TestSearchPageContent({
  projectId,
  query,
}: {
  projectId: string;
  query: SearchParams;
}) {
  if (!(await dbConfigured())) notFound();
  const { project } = await requireProjectScope(projectId);

  // Keep recorded experiment replays and description previews available by deep link.
  if (
    !first(query.selection) &&
    !first(query.experiment) &&
    !first(query.expect) &&
    !first(query.q)
  )
    redirect(`/project/${encodeURIComponent(project.id)}/catalogs/tools`);
  const selectionId = first(query.selection);
  // The picker is a convenience; a failing telemetry read must not stop a typed prompt.
  const [bench, suggestions, selection] = await Promise.all([
    loadBench(project.id, { includeSyncedTools: true }),
    loadOrFallback({
      operation: "playground_suggested_prompts",
      distinctId: `project:${project.id}`,
      fallback: [] as SuggestedPrompt[],
      load: () =>
        withStatementTimeout((db) =>
          loadSuggestedPrompts({ projectId: project.id, window: suggestionWindow(), db }),
        ),
    }),
    selectionId
      ? loadOrFallback({
          operation: "playground_selection_context",
          distinctId: `project:${project.id}`,
          fallback: null as SelectionDetail | null,
          load: () => withStatementTimeout((db) => getSelectionDetail(project.id, selectionId, db)),
        })
      : Promise.resolve(null),
  ]);

  const ranking = selection ? buildSelectionRankingView(selection.records) : null;
  const arms: RecordedArm[] = [
    ...(ranking?.servedArm && ranking.servedResultIds
      ? [
          {
            arm: ranking.servedArm,
            role: "served" as const,
            resultIds: ranking.servedResultIds,
            resultScores: ranking.servedResultScores,
          },
        ]
      : []),
    ...(ranking?.shadowArm && ranking.shadowResultIds
      ? [
          {
            arm: ranking.shadowArm,
            role: "shadow" as const,
            resultIds: ranking.shadowResultIds,
            resultScores: ranking.shadowResultScores,
          },
        ]
      : []),
  ];
  // The recorded query is what the variants belong to; `q` only prefills the box.
  const recordedQuery = selection ? (selectionQuery(selection.records) ?? "") : "";
  const carriedQuery = first(query.q) ?? recordedQuery;
  const view = first(query.view);
  return (
    <PlaygroundWorkbench
      // Remount when the experiment changes: the workbench seeds its ask, its experiment and its
      // auto-run on mount. Keyed on the selection only: it writes `q` itself as you search, and
      // the refresh after a save must not restart the page.
      key={selectionId ?? ""}
      projectId={project.id}
      projectSlug={project.slug}
      bench={bench}
      initialQuery={carriedQuery}
      initialExpected={first(query.expect) ?? null}
      initialView={view === "list" ? "list" : view === "compare" ? "compare" : null}
      suggestions={suggestions}
      embeddingsEnabled={embeddingsConfigured(composition.embeddingProvider)}
      canSaveSearchableDescription
      selectionContext={
        selection && selectionId
          ? {
              selectionId,
              experimentName: first(query.experiment) ?? null,
              query: recordedQuery || carriedQuery,
              arms,
              exactOrder: ranking?.exactOrder ?? null,
            }
          : null
      }
    />
  );
}
