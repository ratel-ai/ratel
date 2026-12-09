import { ExploreLink } from "@/components/console/explore/ExploreLink";
import { TracesUnavailable } from "@/components/console/traces/TracesUnavailable";
import { hasUsableApiKey } from "@/lib/console/has-api-key";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { isDbConfigured } from "@/lib/platform/db/client";
import {
  supplementaryReadTimeoutMs,
  withStatementTimeout,
} from "@/lib/platform/db/statement-timeout";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { projectProfileFor } from "@/lib/readings/trace-signals/profile-store";
import { unifiedRunStatusEnabled } from "@/lib/readings/trace-signals/run-status-gate";
import { getTracesIngestDiagnostics } from "@/lib/synthesis/traces/queries";
import {
  defaultTraceFilterFacetWindow,
  EMPTY_TRACE_FILTER_FACETS,
  getTraceFilterFacets,
} from "@/lib/synthesis/traces/trace-filters";
import {
  hasFilters,
  searchFromParams,
  traceFilterFromSearch,
} from "@/lib/synthesis/traces/v2/filters";
import { loadSessionListPage } from "@/lib/synthesis/traces/v2/sessions-list";
import {
  parseSessionsFilter,
  SESSIONS_FILTER_PARAM,
  type SessionsEmptyKind,
  sessionsEmptyKind,
} from "@/lib/synthesis/traces-sessions/view";
import { exploreTracesHref } from "@/lib/views/explore/links";
import { askCopy, firstMessageFallback, readsAsRuns } from "@/lib/views/project-profile/copy";
import { SessionListView } from "./SessionListView";

/**
 * The Sessions tab (RC-503): the first page of
 * sessions, newest last update first, under All or Failed. Further pages load
 * as the person scrolls (`/api/projects/:id/traces/sessions`).
 */
export async function SessionListPage({
  projectId,
  searchParams,
}: {
  projectId: string;
  searchParams: { [SESSIONS_FILTER_PARAM]?: string | readonly string[] } & Readonly<
    Record<string, string | readonly string[] | undefined>
  >;
}) {
  if (!isDbConfigured()) return <TracesUnavailable />;
  // Checked here too, as upstream does: the list shows each session's ask.
  const { project, organization } = await requireProjectScope(projectId);
  // RAT-2125: under `unifiedRunStatus` a session's failure follows its last run.
  const unifiedRunStatus = await unifiedRunStatusEnabled({
    projectId: project.id,
    organizationId: organization.id,
  });

  const filter = parseSessionsFilter(searchParams[SESSIONS_FILTER_PARAM]);
  const now = new Date();
  // RC-506: the property filters, matched on the per-trace rollup.
  const search = searchFromParams(searchParams);
  // RC-790: the Agent and MCP server filters. Always on here: the core has no
  // `cloud-project-entities` flag.
  const filterOptions = { entities: true };
  const traces = traceFilterFromSearch(search, filterOptions);
  const [page, filterFacets, profile] = await Promise.all([
    loadSessionListPage(project.id, { filter, now, traces, unifiedRunStatus }),
    loadOrFallback({
      operation: "trace_filter_facets",
      distinctId: `project:${project.id}`,
      fallback: EMPTY_TRACE_FILTER_FACETS,
      // Sessions have no time window: the facets use the Turns default range.
      load: () =>
        withStatementTimeout(
          (db) =>
            getTraceFilterFacets(
              project.id,
              defaultTraceFilterFacetWindow(now),
              db,
              undefined,
              filterOptions,
            ),
          {
            operation: "trace_filter_facets",
            timeoutMs: supplementaryReadTimeoutMs(),
          },
        ),
    }),
    // ADR-0020: null with `runSteps` off or nothing read, and the list reads as a chat.
    projectProfileFor(project.id),
  ]);
  // RC-752: turns with no session read "No sessions yet", not "No turns yet".
  let empty: SessionsEmptyKind | null = null;
  if (page.items.length === 0) {
    const filtered = hasFilters("rollup", search, filterOptions);
    const diagnostics =
      filtered || filter === "failed"
        ? { hasEvents: false, hasSpans: false }
        : await getTracesIngestDiagnostics(project.id);
    empty = sessionsEmptyKind({
      filter,
      filtered,
      hasEvents: diagnostics.hasEvents,
      hasSpans: diagnostics.hasSpans,
    });
  }
  // Nothing sent yet: the empty state points at the key onboarding made, or asks for one.
  const hasApiKey = empty === "no-telemetry" && (await hasUsableApiKey(project.id));

  return (
    <SessionListView
      projectId={project.id}
      actions={<ExploreLink href={exploreTracesHref(project.id, search, null)} />}
      filter={filter}
      rows={page.items}
      nextCursor={page.nextCursor}
      now={now.toISOString()}
      empty={empty}
      hasApiKey={hasApiKey}
      filterFacets={filterFacets}
      entities={filterOptions.entities}
      emptyMessage={firstMessageFallback(profile)}
      askNote={askCopy(profile)}
      asRuns={readsAsRuns(profile)}
      {...(unifiedRunStatus ? { unifiedRunStatus: true } : {})}
    />
  );
}
