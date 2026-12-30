import { Page, PageBody } from "@ratel/design-system/page-header";
import { Skeleton, TextPlaceholder } from "@ratel/design-system/states";
import { Suspense } from "react";
import { EditBar, HeaderInEditMode } from "@/components/console/home/focused/EditMode";
import {
  FocusedOverviewPage,
  OverviewHeaderStatus,
  OverviewHeaderTour,
} from "@/components/console/home/focused/FocusedOverviewPage";
import { OverviewTitle } from "@/components/console/home/focused/FocusedOverviewView";
import { OverviewLayoutHost } from "@/components/console/home/focused/OverviewLayout";
import {
  OverviewSkeleton,
  OverviewStatusSkeleton,
} from "@/components/console/home/OverviewSkeleton";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
import { readOverviewScope, readTourOffer } from "./overview-reads";

export const metadata = { title: "Project home" };

type ProjectHomePageProps = {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/**
 * A project's home: the Overview, a recap of it.
 *
 * Owned (ADR-0004): the project comes from the console scope (the session's organization, a 404
 * otherwise).
 *
 * Synchronous: the page draws its header (the project's name, the status and the tour, each in a
 * small Suspense) before any read, then the body in its own Suspense. The edit bar and Edit read
 * the layout through the host once the body has it (`OverviewLayoutHost`).
 */
export default function ProjectHomePage({ params, searchParams }: ProjectHomePageProps) {
  return (
    <Page>
      <OverviewLayoutHost>
        <EditBar />
        <HeaderInEditMode>
          <ConsoleHeader
            title={
              <Suspense fallback={<TextPlaceholder className="w-40" />}>
                {params.then(({ projectId }) => (
                  <ProjectName projectId={projectId} />
                ))}
              </Suspense>
            }
            actions={
              <>
                <Suspense fallback={<OverviewStatusSkeleton />}>
                  {params.then(({ projectId }) => (
                    <ProjectStatus projectId={projectId} />
                  ))}
                </Suspense>
                <Suspense fallback={<Skeleton className="h-7 w-28 max-md:hidden" />}>
                  {params.then(({ projectId }) => (
                    <ProjectTour projectId={projectId} />
                  ))}
                </Suspense>
              </>
            }
          />
        </HeaderInEditMode>
        {/* Wide: the widget grid and the map use the whole screen, not a 1200px column. */}
        <PageBody wide>
          <Suspense fallback={<OverviewSkeleton />}>
            {Promise.all([params, searchParams]).then(([{ projectId }, { peek }]) => (
              <ProjectHomeBody projectId={projectId} peek={peek} />
            ))}
          </Suspense>
        </PageBody>
      </OverviewLayoutHost>
    </Page>
  );
}

async function ProjectName({ projectId }: { projectId: string }) {
  const scope = await readOverviewScope(projectId);
  return scope ? <OverviewTitle project={scope.project} /> : "Overview";
}

async function ProjectStatus({ projectId }: { projectId: string }) {
  const scope = await readOverviewScope(projectId);
  return scope ? <OverviewHeaderStatus projectId={scope.project.id} /> : null;
}

async function ProjectTour({ projectId }: { projectId: string }) {
  const scope = await readOverviewScope(projectId);
  if (!scope) return null;
  return (
    <OverviewHeaderTour
      isDemo={scope.project.isDemo}
      offerTour={await readTourOffer(scope)}
      inSupportSession={scope.inSupportSession}
    />
  );
}

async function ProjectHomeBody({
  projectId,
  peek,
}: {
  projectId: string;
  peek: string | string[] | undefined;
}) {
  const scope = await readOverviewScope(projectId);
  if (!scope) {
    return (
      <DatabaseUnavailableNotice>
        Project data becomes available once setup finishes.
      </DatabaseUnavailableNotice>
    );
  }
  return (
    <FocusedOverviewPage
      project={scope.project}
      organization={scope.organization}
      peek={peek}
      inSupportSession={scope.inSupportSession}
    />
  );
}
