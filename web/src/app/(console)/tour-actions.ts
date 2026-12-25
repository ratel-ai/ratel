"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { composition } from "@/lib/composition/ports";
import { TOUR_STATUS_COOKIE } from "@/lib/console/onboarding/tour-cookie";
import {
  isOnboardingTourStatus,
  type OnboardingTourStatus,
} from "@/lib/console/onboarding/tour-state";
import { saveTourStatus } from "@/lib/console/onboarding/tour-status";
import { BASE_URL } from "@/lib/platform/app-config";
import { isDbConfigured } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { getSessionContext } from "@/lib/platform/session";
import { trackProductEvent } from "@/lib/platform/telemetry";

const logger = getLogger("onboarding/tour");

/**
 * Record that the signed-in user finished (or skipped) the guided tour.
 *
 * Owned (ADR-0004): upstream writes `users.onboarding_tour_status`; the users table is the
 * private edition's, so the edition keeps the status (`SessionPort.tourStatus`) and decides when
 * it writes nothing. Without one it is a cookie (`tour-cookie.ts`), written only when it changes,
 * `Secure` when this deployment's origin is https, as the last-project cookie is.
 *
 * `status` arrives from the browser, so it is validated here rather than trusted: a server
 * action is a public endpoint.
 */
export async function finishOnboardingTourAction(
  status: OnboardingTourStatus,
  lastStepId: string,
  stepsViewed: number,
): Promise<void> {
  if (!isOnboardingTourStatus(status)) {
    logger.warn({ status }, "rejected unknown onboarding tour status");
    return;
  }
  if (!isDbConfigured()) return;

  const context = await getSessionContext();
  if (!context) return;

  const cookieStore = await cookies();
  await saveTourStatus(status, {
    edition: composition.session.tourStatus,
    cookie: {
      current: () => cookieStore.get(TOUR_STATUS_COOKIE)?.value,
      write: (cookie) => {
        cookieStore.set(cookie.name, cookie.value, cookie.options);
      },
      secure: BASE_URL.startsWith("https://"),
    },
  });
  // Every project's Overview offers the tour while it is not done. The edition keeps the status
  // in its database, where no cookie write clears the browser's cache.
  // With a type, Next needs the route file's path, route groups included.
  revalidatePath("/(console)/project/[projectId]", "page");
  logger.info(
    {
      userId: context.user.id,
      orgId: context.organization.id,
      status,
      lastStepId,
      stepsViewed,
    },
    "onboarding tour finished",
  );
  await trackProductEvent(
    "onboarding_tour_finished",
    { externalId: context.user.externalId, orgId: context.organization.id },
    {
      outcome: status,
      last_step_id: String(lastStepId).slice(0, 64),
      steps_viewed: Number.isFinite(stepsViewed) ? stepsViewed : 0,
    },
  );
}
