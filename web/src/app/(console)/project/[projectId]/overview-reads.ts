import { cookies } from "next/headers";
import { cache } from "react";
import { readProjectSetup } from "@/lib/agents/cards/setup-wiring";
import { composition } from "@/lib/composition/ports";
import { TOUR_STATUS_COOKIE } from "@/lib/console/onboarding/tour-cookie";
import { shouldOfferTour } from "@/lib/console/onboarding/tour-state";
import { readTourStatus } from "@/lib/console/onboarding/tour-status";
import { findProjectScope, requireProjectScope } from "@/lib/console/scope/project-scope";
import { dbConfigured } from "@/lib/platform/db/request";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";

/**
 * The Overview page's reads, once per request (React `cache`): the header's title, status and tour
 * and the body each read in their own Suspense, and ask here for the same rows.
 */

/** The project and whether the reader is in a support session; null without a database. */
export const readOverviewScope = cache(async (projectId: string) => {
  if (!(await dbConfigured())) return null;
  const [{ project, organization }, inSupportSession] = await Promise.all([
    requireProjectScope(projectId),
    isRestrictedBySupportSession(),
  ]);
  return { project, organization, inSupportSession };
});

/** The setup of the project for the signed-in member; null when they are not a member of it. */
export const readOverviewSetup = cache(async (projectId: string) => {
  const scope = await findProjectScope(projectId);
  if (!scope) return null;
  const setup = await readProjectSetup({
    projectId: scope.project.id,
    organizationId: scope.organization.id,
    member: { externalId: scope.user.externalId, role: scope.role },
    restricted: await isRestrictedBySupportSession(),
  });
  return setup && { scope, setup };
});

/**
 * Whether the tour starts on its own. Only for somebody who has never finished it; everyone else
 * keeps the button and decides for themselves. Inside an admin support session the operator came
 * to look at the data, not to be onboarded: no auto-start. The tour points at numbers, issues and
 * cards, so it comes after the setup: before that it would cover the one thing the page asks for.
 * How a person left the tour is the edition's to keep (`SessionPort.tourStatus`), or a cookie.
 */
export async function readTourOffer(
  scope: NonNullable<Awaited<ReturnType<typeof readOverviewScope>>>,
): Promise<boolean> {
  if (scope.inSupportSession) return false;
  const cookieStore = await cookies();
  const tourStatus = await readTourStatus({
    edition: composition.session.tourStatus,
    cookie: () => cookieStore.get(TOUR_STATUS_COOKIE)?.value,
  });
  if (!shouldOfferTour(tourStatus)) return false;
  const { project } = scope;
  if (project.isDemo) return true;
  const read = await readOverviewSetup(project.id).catch(() => null);
  // Who is there when the setup ends did it, or saw it: the tour does not open over the end.
  return read !== null && read.setup.over && !read.setup.completed;
}
