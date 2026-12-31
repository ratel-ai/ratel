import { notFound } from "next/navigation";
import { cache } from "react";
import { TraceCommit } from "@/components/console/repositories/TraceCommit";
import { TraceScores } from "@/components/console/scorers/TraceScores";
import { TracesUnavailable } from "@/components/console/traces/TracesUnavailable";
import { TraceView } from "@/components/console/traces/TraceView";
import { getProjectScope } from "@/lib/console/scope/project-scope";
import { dbConfigured } from "@/lib/platform/db/request";
import { withStatementTimeout } from "@/lib/platform/db/statement-timeout";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { missingParentRunsEnabled } from "@/lib/readings/trace-signals/missing-parent-gate";
import { unifiedRunStatusEnabled } from "@/lib/readings/trace-signals/run-status-gate";
import { firstParam, searchFromParams } from "@/lib/synthesis/traces/v2/filters";
import { runsListPath } from "@/lib/synthesis/traces/v2/run-noun";
import type { TraceListSearchParams } from "@/lib/synthesis/traces/view";
import { traceCommitOf } from "@/lib/views/repositories";
import { scoresOfTrace } from "@/lib/views/scorers/store";
import { loadTraceSession } from "@/lib/views/session-chat/trace-session";
import { contentOptIn } from "@/lib/views/session-replay/runs";
import { traceProfileFor } from "@/lib/views/traces/trace-profile";
import { loadTraceViewProps } from "@/lib/views/traces/trace-view-props";

type TraceSearchParams = TraceListSearchParams & {
  span?: string | readonly string[];
  tab?: string | readonly string[];
};

/**
 * The v2 full trace's data: the same span load and lifecycle records the v1
 * page reads, plus the run summary for the header. The list's query rides
 * along so Compare goes back to the exact list view. Once per request (React
 * `cache`): the page's header parts and its body each ask here. Null without a
 * database; not found for a trace the project does not have.
 */
export const readTracePage = cache(async (projectId: string, traceId: string, query: string) => {
  if (!(await dbConfigured())) return null;
  const searchParams = JSON.parse(query) as TraceSearchParams;
  const { project, organization } = await getProjectScope(projectId);

  const { span, tab, ...listParams } = searchParams;
  const requestedTab = firstParam(tab);
  const tracesPath = `/project/${encodeURIComponent(project.id)}/traces`;
  const id = traceId.toLowerCase();
  // ADR-0020: what content the traces hold, for the reader's organization; null when unreadable.
  const profile = await traceProfileFor(project.id);
  const props = await loadTraceViewProps(project.id, id, {
    profile,
    unifiedRunStatus: await unifiedRunStatusEnabled({
      organizationId: organization.id,
      projectId: project.id,
    }),
    missingParentRuns: await missingParentRunsEnabled({
      organizationId: organization.id,
      projectId: project.id,
    }),
    listHref: `${tracesPath}${searchFromParams({ ...listParams, peek: undefined, compare: undefined, project: undefined })}`,
    compareHref: `${tracesPath}${searchFromParams({ ...listParams, peek: undefined, project: undefined, compare: id })}`,
    tab: requestedTab,
    spanId: firstParam(span) ?? null,
  });
  if (!props) notFound();
  // RC-503: Traces opens on Sessions, so the crumb and Compare go back to the Turns tab.
  const list = runsListPath(tracesPath);
  props.listHref = props.listHref.replace(tracesPath, list);
  props.compareHref = props.compareHref.replace(tracesPath, list);
  return { projectId: project.id, id, props };
});

/** The address's query as `readTracePage` keys it: the same text for the header and the body. */
export function traceQueryKey(searchParams: TraceSearchParams): string {
  return JSON.stringify(searchParams);
}

/**
 * The full trace's body: the view under the header the page draws, with the run's session, its
 * scores and its commit.
 */
export async function TracePageV2({
  projectId,
  traceId,
  searchParams,
}: {
  projectId: string;
  traceId: string;
  searchParams: TraceSearchParams;
}) {
  const read = await readTracePage(projectId, traceId, traceQueryKey(searchParams));
  if (!read) return <TracesUnavailable />;
  const project = { id: read.projectId };
  const { id, props } = read;
  // RC-472: a turn links to its full session, and keeps the session's turns on top.
  const traceSession = await loadOrFallback({
    operation: "trace_session",
    distinctId: `project:${project.id}`,
    fallback: null,
    load: () =>
      withStatementTimeout(
        async (db) =>
          loadTraceSession(project.id, id, { readContent: await contentOptIn(project.id, db) }, db),
        { operation: "trace_session" },
      ),
  });
  const scores = await loadOrFallback({
    operation: "trace_scores",
    distinctId: `project:${project.id}`,
    fallback: [],
    load: () => scoresOfTrace(project.id, id),
  });
  const commit = await loadOrFallback({
    operation: "trace_commit",
    distinctId: `project:${project.id}`,
    fallback: null,
    load: () => traceCommitOf(project.id, id),
  });
  return (
    <TraceView
      {...props}
      bodyOnly
      session={traceSession}
      commit={<TraceCommit commit={commit} />}
      scores={<TraceScores projectId={project.id} scores={scores} />}
    />
  );
}

// Moved to lib so get_trace's MCP view reads a run the same way; the session replay page imports it from here.
export { loadTraceViewProps } from "@/lib/views/traces/trace-view-props";
