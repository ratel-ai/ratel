import { type FixStageView, loadFixStages } from "@/lib/agents/fix-requests/view";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { dbConfigured } from "@/lib/platform/db/request";
import { getLogger } from "@/lib/platform/logger";
import type { Organization } from "@/lib/platform/organizations";
import { reportServerException } from "@/lib/platform/telemetry";
import { listEvalBadges } from "@/lib/views/eval-gate/service";
import type { EvalBadge } from "@/lib/views/eval-gate/types";
import { fixRequestsEnabled } from "@/lib/views/fix-requests/gate";
import { type ArchivedFix, loadArchivedFixes } from "@/lib/views/fixes/archived";
import { loadFixes } from "@/lib/views/fixes/load";
import { listProjectShipments } from "@/lib/views/fixes/loop-queries";
import type { ReleaseMark } from "@/lib/views/fixes/release";
import { type FixShipped, shippedByFix } from "@/lib/views/fixes/shipped";
import type { FixesModel } from "@/lib/views/fixes/types";
import type { SectionProgress } from "@/lib/views/freshness/model";
import { loadPageProgress } from "@/lib/views/freshness/page";
import { sessionIssueAgentEnabled } from "@/lib/views/health/issue-judge/gate";
import { issueArchiveEnabled } from "@/lib/views/health/session-issues/gate";
import { releaseServiceDeps, releasesFor } from "@/lib/views/repositories";

export type FixesPageData =
  | { kind: "no-db" }
  | {
      kind: "ready";
      projectId: string;
      model: FixesModel;
      now: string;
      /** Each fix's eval gate badge, by fix id. */
      evalBadges: Record<string, EvalBadge>;
      /** Each shipped fix's newest shipment, by fix id. */
      shipped: Record<string, FixShipped>;
      /** Where the jobs that find fixes stand (RC-210); null when the read failed. */
      progress: SectionProgress | null;
      /** The archived fixes with "Unarchive" (`sessionIssues`); null when the switch is off. Empty when the read failed. */
      archived: ArchivedFix[] | null;
      /** The project's releases, oldest first, for the release filter; empty when none shows. */
      releases: ReleaseMark[];
      /** Each open fix's stage and requests (`fixRequests`, RTL-2302); null when the switch is off. */
      requests: Record<string, FixStageView> | null;
    };

const logger = getLogger("fixes/data");

/**
 * What Fixes reads: the scope, then every source of fixes (`loadFixes`,
 * where each one degrades on its own). On for every project: no flag.
 * Owned (ADR-0004): the project comes from the console scope, a 404 otherwise.
 */
export async function loadFixesPage(projectId: string): Promise<FixesPageData> {
  if (!(await dbConfigured())) return { kind: "no-db" };
  const { project, organization, user } = await requireProjectScope(projectId);
  const now = new Date();
  const [model, evalBadges, shipped, progress, archived, releases] = await Promise.all([
    loadFixes({ projectId: project.id, organization, now }),
    loadEvalBadges(project.id, user.externalId),
    loadShipped(project.id, user.externalId),
    loadPageProgress(project.id, "fixes"),
    loadArchived(project.id, organization, user.externalId),
    loadReleases(project.id),
  ]);
  const requests = await loadRequests(project.id, organization.id, user.externalId, model);
  return {
    kind: "ready",
    projectId: project.id,
    model,
    now: now.toISOString(),
    evalBadges,
    shipped,
    progress,
    archived,
    releases,
    requests,
  };
}

/** Each open fix's stage and requests, behind `fixRequests`. A failed read costs the chips, never the page. */
async function loadRequests(
  projectId: string,
  organizationId: string,
  externalId: string,
  model: FixesModel,
): Promise<Record<string, FixStageView> | null> {
  if (!(await fixRequestsEnabled({ projectId, organizationId, actor: externalId }))) return null;
  try {
    return await loadFixStages(projectId, model.open);
  } catch (err) {
    logger.error({ err, project_id: projectId }, "fix requests read failed");
    reportServerException(err, externalId, { project_id: projectId, operation: "fix_requests" });
    return {};
  }
}

/** The archived fixes, behind `sessionIssues` (null when off). A failed read costs the list, never the page. */
async function loadArchived(
  projectId: string,
  organization: Organization,
  externalId: string,
): Promise<ArchivedFix[] | null> {
  if (!(await issueArchiveEnabled(organization))) return null;
  try {
    // Fail closed: off, no fix of the Project Agent is read.
    const agentFixes = await sessionIssueAgentEnabled(organization);
    return await loadArchivedFixes(projectId, undefined, agentFixes ? { agentFixes } : {});
  } catch (err) {
    logger.error({ err, project_id: projectId }, "archived fixes read failed");
    reportServerException(err, externalId, { project_id: projectId, operation: "fixes_archived" });
    return [];
  }
}

/**
 * The releases the filter offers (RAT-2206's timeline, from a linked repository). A failed read costs the filter, never the page.
 */
async function loadReleases(projectId: string): Promise<ReleaseMark[]> {
  try {
    const releases = await releasesFor(projectId, releaseServiceDeps());
    return releases.map(({ release, firstSeenAt }) => ({ release, firstSeenAt }));
  } catch (err) {
    logger.error({ err, project_id: projectId }, "fix releases read failed");
    return [];
  }
}

/**
 * Which fixes shipped (RC-72, `fix_shipments` rows `mark_fix_shipped` wrote). A failed
 * read costs the marks, never the page: every fix then reads as before.
 */
async function loadShipped(
  projectId: string,
  externalId: string,
): Promise<Record<string, FixShipped>> {
  try {
    return shippedByFix(projectId, await listProjectShipments(projectId));
  } catch (err) {
    logger.error({ err, project_id: projectId }, "fix shipments read failed");
    reportServerException(err, externalId, { project_id: projectId, operation: "fix_shipments" });
    return {};
  }
}

/**
 * The eval gate's badges. A failed read costs the badges, never the page: every fix then reads
 * "Not simulated".
 */
async function loadEvalBadges(
  projectId: string,
  externalId: string,
): Promise<Record<string, EvalBadge>> {
  try {
    return await listEvalBadges(projectId);
  } catch (err) {
    logger.error({ err, project_id: projectId }, "fix eval badges read failed");
    reportServerException(err, externalId, {
      project_id: projectId,
      operation: "fix_eval_badges",
    });
    return {};
  }
}
