import { cookies } from "next/headers";
import { cache } from "react";
import { readProjectSetup } from "@/lib/agents/cards/setup-wiring";
import { composition } from "@/lib/composition/ports";
import { TOUR_STATUS_COOKIE } from "@/lib/console/onboarding/tour-cookie";
import { offersTour } from "@/lib/console/onboarding/tour-offer";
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

/** Whether the tour opens by itself (`offersTour`), from how the person left it before. */
export async function readTourOffer(
  scope: NonNullable<Awaited<ReturnType<typeof readOverviewScope>>>,
): Promise<boolean> {
  const { project } = scope;
  const cookieStore = await cookies();
  return offersTour(
    {
      supportSession: scope.inSupportSession,
      stored: () =>
        readTourStatus({
          edition: composition.session.tourStatus,
          cookie: () => cookieStore.get(TOUR_STATUS_COOKIE)?.value,
        }),
    },
    {
      isDemo: project.isDemo,
      setupOver: async () =>
        (await readOverviewSetup(project.id).catch(() => null))?.setup.over === true,
    },
  );
}
