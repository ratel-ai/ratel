import { cookies } from "next/headers";
import { Suspense } from "react";
import { FocusedOverviewPage } from "@/components/console/home/focused/FocusedOverviewPage";
import { OverviewSkeleton } from "@/components/console/home/OverviewSkeleton";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { composition } from "@/lib/composition/ports";
import { TOUR_STATUS_COOKIE } from "@/lib/console/onboarding/tour-cookie";
import { shouldOfferTour } from "@/lib/console/onboarding/tour-state";
import { readTourStatus } from "@/lib/console/onboarding/tour-status";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { dbConfigured } from "@/lib/platform/db/request";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";
import { readFirstData } from "@/lib/views/home/first-data";

export const metadata = { title: "Project home" };

/**
 * A project's home: the Overview, a recap of it.
 *
 * Owned (ADR-0004): the project comes from the console scope (the session's
 * organization, a 404 otherwise). How a person left the guided tour is the
 * edition's to keep (`SessionPort.tourStatus`; upstream reads the user row), or
 * a cookie without one.
 */
export default function ProjectHomePage(props: ProjectHomePageProps) {
  // The page owns its skeleton: the prefetched App Shell shows it on click, before any read.
  return (
    <Suspense fallback={<OverviewSkeleton />}>
      <ProjectHomeContent {...props} />
    </Suspense>
  );
}

type ProjectHomePageProps = {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

async function ProjectHomeContent({ params, searchParams }: ProjectHomePageProps) {
  if (!(await dbConfigured())) {
    return (
      <DatabaseUnavailable title="Overview">
        Project data becomes available once setup finishes.
      </DatabaseUnavailable>
    );
  }

  const { projectId } = await params;
  const { project, organization } = await requireProjectScope(projectId);
  // Auto-start only for somebody who has never finished it. Everyone else keeps
  // the button and decides for themselves.
  // Inside an admin support session the operator came to look at the data,
  // not to be onboarded: no auto-start, and finishing records nothing.
  const cookieStore = await cookies();
  const tourStatus = await readTourStatus({
    edition: composition.session.tourStatus,
    cookie: () => cookieStore.get(TOUR_STATUS_COOKIE)?.value,
  });
  const inSupportSession = await isRestrictedBySupportSession();
  const { range, peek } = await searchParams;
  const hasData =
    project.isDemo || (await readFirstData(project.id).catch(() => ({ arrived: true }))).arrived;
  return (
    <FocusedOverviewPage
      project={project}
      organization={organization}
      range={range}
      peek={peek}
      // The tour points at numbers, issues and cards: on a project with no run yet it would
      // cover the one thing the page asks for, the first run.
      offerTour={!inSupportSession && shouldOfferTour(tourStatus) && (project.isDemo || hasData)}
      inSupportSession={inSupportSession}
    />
  );
}
