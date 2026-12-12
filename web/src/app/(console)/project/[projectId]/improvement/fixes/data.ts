import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { dbConfigured } from "@/lib/platform/db/request";
import { getLogger } from "@/lib/platform/logger";
import type { Organization } from "@/lib/platform/organizations";
import { reportServerException } from "@/lib/platform/telemetry";
import { evalGateEnabledFor } from "@/lib/views/eval-gate/gate";
import { listEvalBadges } from "@/lib/views/eval-gate/service";
import type { EvalBadge } from "@/lib/views/eval-gate/types";
import { loadFixes } from "@/lib/views/fixes/load";
import { listProjectShipments } from "@/lib/views/fixes/loop-queries";
import type { ReleaseMark } from "@/lib/views/fixes/release";
import { type FixShipped, shippedByFix } from "@/lib/views/fixes/shipped";
import type { FixesModel } from "@/lib/views/fixes/types";
import type { SectionProgress } from "@/lib/views/freshness/model";
import { loadPageProgress } from "@/lib/views/freshness/page";
import { releaseServiceDeps, releasesFor } from "@/lib/views/repositories";

export type FixesPageData =
  | { kind: "no-db" }
  | {
      kind: "ready";
      projectId: string;
      model: FixesModel;
      now: string;
      /** Each fix's eval gate badge, by fix id; null when `evalGate` is off. */
      evalBadges: Record<string, EvalBadge> | null;
      /** Each shipped fix's newest shipment, by fix id. */
      shipped: Record<string, FixShipped>;
      /** Where the jobs that find fixes stand (RC-210); null when the read failed. */
      progress: SectionProgress | null;
      /** The project's releases, oldest first, for the release filter; empty when none shows. */
      releases: ReleaseMark[];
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
  const [model, evalBadges, shipped, progress, releases] = await Promise.all([
    loadFixes({ projectId: project.id, organization, now }),
    loadEvalBadges(project.id, organization, user.externalId),
    loadShipped(project.id, user.externalId),
    loadPageProgress(project.id, "fixes"),
    loadReleases(project.id),
  ]);
  return {
    kind: "ready",
    projectId: project.id,
    model,
    now: now.toISOString(),
    evalBadges,
    shipped,
    progress,
    releases,
  };
}

/**
 * The releases the filter offers (RAT-2206's timeline, behind `githubRepositories` and a linked
 * repository). A failed read costs the filter, never the page.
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
 * The eval gate's badges, behind `evalGate` (null when off). A failed
 * read costs the badges, never the page: every fix then reads "Not simulated".
 */
async function loadEvalBadges(
  projectId: string,
  organization: Organization,
  externalId: string,
): Promise<Record<string, EvalBadge> | null> {
  if (!(await evalGateEnabledFor(organization))) return null;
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
