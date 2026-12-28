import { and, eq } from "drizzle-orm";
import { notFound } from "@/lib/mcp/errors";
import type { OperationContext } from "@/lib/mcp/registry";
import { getDb } from "@/lib/platform/db/client";
import { getAgentHealthLimits } from "@/lib/platform/entitlements";
import { getOrganizationByProjectId } from "@/lib/platform/organizations";
import { figureCaption, signalTitle } from "@/lib/readings/trace-signals/claims";
import { type TraceSignalRow, traceSignals } from "@/lib/readings/trace-signals/schema";
import { loadCatalogNames } from "@/lib/readings/trace-signals/signals/analysis-context";
import { evidenceSpanDays } from "@/lib/readings/trace-signals/signals/project-metrics";
import { latestSignalRun, listOpenSignals } from "@/lib/readings/trace-signals/signals/queries";
import { SIGNAL_KINDS, type SignalKind } from "@/lib/readings/trace-signals/view";
import { loadWorkflowLabels } from "@/lib/readings/trace-signals/workflows/label-queries";
import { isAbilityFix } from "@/lib/views/fixes/ability-fixes";
import { isHallucinationFix } from "@/lib/views/fixes/hallucination-fixes";
import { issueHref } from "@/lib/views/fixes/href";
import { loadFixes } from "@/lib/views/fixes/load";
import type { FixesModel } from "@/lib/views/fixes/types";
import { agentHealthEnabled, toIngestFlagOrganization } from "@/lib/views/health/agent-health-flag";
import { claimModel } from "@/lib/views/health/signals/claims-model";
import { parseRunSummary, toSignalRecord } from "@/lib/views/health/signals/page-view";
import { metricRef, traceRef, withHref } from "@/lib/views/lineage/refs";
import { firstTraceOf, sampledTurnIds, traceIdsForTurns } from "@/lib/views/lineage/turn-traces";
import type { LineageRef } from "@/lib/views/lineage/types";

/**
 * The reads behind the loop tools: insights in the words Agent health uses,
 * and the project's fixes as `lib/fixes` builds them for the Fixes page. Each
 * insight carries its lineage source (the trace it was seen in, or the run
 * that measured it), so every tool result can say where it came from.
 */

export interface InsightView {
  id: string;
  kind: string;
  title: string;
  claim: string;
  cost: string;
  whatToDo: string;
  figure: { display: string; caption: string } | null;
  caveat: string | null;
  severity: number;
  impact: number;
  n: number;
  status: string;
  subject: { kind: string; key: string; tools: { id: string; name: string }[] };
  firstSeenAt: string;
  lastSeenAt: string;
  href: string;
  source: LineageRef;
}

/**
 * Where an insight came from, as RC-45's `sourceOf` says it: the first sampled
 * trace, else the reading it fired on (a metric named by its signal kind).
 */
export function insightSource(
  projectId: string,
  row: Pick<TraceSignalRow, "kind">,
  traceId: string | null,
): LineageRef {
  if (traceId) return withHref(traceRef(traceId, `Trace ${traceId.slice(0, 8)}`), projectId);
  return withHref(
    metricRef(row.kind, isSignalKind(row.kind) ? signalTitle(row.kind) : undefined),
    projectId,
  );
}

function isSignalKind(kind: string): kind is SignalKind {
  return (SIGNAL_KINDS as readonly string[]).includes(kind);
}

/** Turn signal rows into insights, in their stored order (worst first). */
export async function toInsights(
  projectId: string,
  rows: readonly TraceSignalRow[],
): Promise<InsightView[]> {
  if (rows.length === 0) return [];
  const [names, labels, run] = await Promise.all([
    loadCatalogNames(projectId),
    loadWorkflowLabels(projectId),
    latestSignalRun(projectId, undefined, "completed"),
  ]);
  const summary = run ? parseRunSummary(run.summary) : null;
  const spanDays =
    run && summary
      ? evidenceSpanDays(summary.daily, run.windowEnd, run.windowDays) || run.windowDays
      : 30;
  const sampled = rows.map((row) => sampledTurnIds(row.evidence));
  const traces = await traceIdsForTurns(projectId, sampled.flat());

  return rows.flatMap((row, i): InsightView[] => {
    const record = toSignalRecord(row);
    // A kind this build cannot put in words is left out, as on Agent health.
    if (!record) return [];
    const claim = claimModel(record, names, spanDays, labels);
    const traceId = firstTraceOf(sampled[i]!, traces);
    return [
      {
        id: record.id,
        kind: record.kind,
        title: signalTitle(record.kind),
        claim: claim.claim,
        cost: claim.cost,
        whatToDo: claim.fix,
        figure: claim.figure.display
          ? { display: claim.figure.display, caption: figureCaption(record.kind, claim.figure) }
          : null,
        caveat: claim.caveat,
        severity: record.severity,
        impact: record.impact,
        n: record.n,
        status: record.status,
        subject: {
          kind: record.subjectKind,
          key: record.subjectKey,
          tools: record.subjectIds.map((id) => ({ id, name: names.get(id) ?? id })),
        },
        firstSeenAt: record.firstSeenAt,
        lastSeenAt: record.lastSeenAt,
        href: issueHref(projectId, record.id),
        source: insightSource(projectId, row, traceId),
      },
    ];
  });
}

/**
 * The open rows Agent health shows on this plan, worst first: none when Agent
 * health is off for the project, and only the first `agentHealthSignalsShown`
 * of the rows the page can put in words, the same cut and order as the page
 * (`applyPlanLimits`) and its example route (`readIssueExamples`). A project
 * without an organization reads as the free plan, as the page model does.
 */
export async function shownOpenSignals(
  projectId: string,
  deps: {
    getOrganization: typeof getOrganizationByProjectId;
    enabled: typeof agentHealthEnabled;
    listOpen: (projectId: string) => Promise<TraceSignalRow[]>;
  } = {
    getOrganization: getOrganizationByProjectId,
    enabled: agentHealthEnabled,
    listOpen: (id) => listOpenSignals(id),
  },
): Promise<TraceSignalRow[]> {
  const organization = await deps.getOrganization(projectId);
  if (!(await deps.enabled(projectId, toIngestFlagOrganization(organization)))) return [];
  // Owned: plans are the edition's, so an unknown organization reads the edition's default
  // limits (upstream reads its Free plan's).
  const shown = getAgentHealthLimits(organization ?? { id: "" }).agentHealthSignalsShown;
  const rows = (await deps.listOpen(projectId)).filter((row) => toSignalRecord(row) !== null);
  return Number.isFinite(shown) ? rows.slice(0, Math.max(0, Math.floor(shown))) : rows;
}

export async function loadOpenInsights(projectId: string): Promise<InsightView[]> {
  return toInsights(projectId, await shownOpenSignals(projectId));
}

/** One insight by id, whatever its status; null when the project has no such insight. */
export async function loadInsight(
  projectId: string,
  insightId: string,
): Promise<InsightView | null> {
  if (!/^[0-9a-f-]{36}$/i.test(insightId)) return null;
  const rows = await getDb()
    .select()
    .from(traceSignals)
    .where(and(eq(traceSignals.projectId, projectId), eq(traceSignals.id, insightId)))
    .limit(1);
  const [insight] = await toInsights(projectId, rows);
  return insight ?? null;
}

/**
 * The project's fixes, as the Fixes page reads them; null when the project has no organization.
 * `mayRead`: whether the caller may read captured text (the tools people ask for are named from
 * it). For one fix by its id, `fixId` leaves the hallucinations' fixes out unless it is one of
 * them: reading them opens the conversations behind them.
 */
/** Whether this caller may read captured text; absent, it may not. */
export type MayRead = (ctx: Pick<OperationContext, "auth" | "projectId">) => Promise<boolean>;

/**
 * Stops a caller that may not know of this fix: a tool to build is named from
 * people's words, so without the right to read content it is not found, as in
 * list_fixes and get_fix.
 */
export async function requireReadableFix(
  deps: { mayRead?: MayRead },
  ctx: Pick<OperationContext, "auth" | "projectId">,
  fixId: string,
): Promise<void> {
  if (isAbilityFix(fixId) && !((await deps.mayRead?.(ctx)) ?? false)) throw notFound("fix");
}

export async function loadProjectFixes(
  projectId: string,
  fixId?: string,
  { mayRead }: { mayRead?: boolean } = {},
): Promise<FixesModel | null> {
  const organization = await getOrganizationByProjectId(projectId);
  if (!organization) return null;
  return loadFixes({
    projectId,
    organization,
    topics: false,
    hallucinations: fixId === undefined || isHallucinationFix(fixId),
    ...(mayRead === undefined ? {} : { abilities: { mayRead } }),
  });
}
