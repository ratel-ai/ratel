import { Page, PageBody } from "@ratel/design-system/page-header";
import { Suspense } from "react";
import { readFixesPage } from "@/app/(console)/project/[projectId]/improvement/fixes/data";
import { FIXES_PAGE_HEADER, FixesBody } from "@/components/console/fixes/FixesPage";
import { FixesSkeleton } from "@/components/console/fixes/FixesSkeleton";
import { AnalysisStatus } from "@/components/console/freshness/AnalysisStatus";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";

export const metadata = { title: "Need you" };

type FixesRouteProps = { params: Promise<{ projectId: string }> };

/**
 * Improvements, Fixes: one list of the changes that would make the agent
 * better, whatever found them. Filters (`?kind=`, `?task=`, `?tool=`,
 * `?topic=`, `?release=`) and the open fix (`?peek=`) live in the URL and are read on
 * the client. Owned (ADR-0004): no Cloud flag gate.
 *
 * Synchronous: the header (its words at once, the analysis status once the read lands) and the
 * body in its own Suspense, so a click shows the header before any read.
 */
export default function FixesRoute({ params }: FixesRouteProps) {
  return (
    <Page>
      <ConsoleHeader {...FIXES_PAGE_HEADER} actions={<FixesStatus params={params} />} />
      <PageBody wide>
        <Suspense fallback={<FixesSkeleton />}>
          {params.then(({ projectId }) => (
            <FixesRouteBody projectId={projectId} />
          ))}
        </Suspense>
      </PageBody>
    </Page>
  );
}

/**
 * The analysis status in the header. It shows only while an analysis runs, so it has no
 * placeholder: a skeleton would stand for nothing on most loads.
 */
function FixesStatus({ params }: FixesRouteProps) {
  return (
    <Suspense fallback={null}>
      {params.then(({ projectId }) => (
        <FixesStatusRead projectId={projectId} />
      ))}
    </Suspense>
  );
}

async function FixesStatusRead({ projectId }: { projectId: string }) {
  const data = await readFixesPage(projectId);
  if (data.kind === "no-db") return null;
  return <AnalysisStatus projectId={data.projectId} section="fixes" initial={data.progress} />;
}

async function FixesRouteBody({ projectId }: { projectId: string }) {
  const data = await readFixesPage(projectId);
  if (data.kind === "no-db")
    return (
      <DatabaseUnavailableNotice>
        Fixes become available once setup finishes.
      </DatabaseUnavailableNotice>
    );
  return (
    <FixesBody
      projectId={data.projectId}
      model={data.model}
      now={data.now}
      evalBadges={data.evalBadges}
      shipped={data.shipped}
      taskSimulations
      progress={data.progress}
      archived={data.archived}
      releases={data.releases}
      requests={data.requests}
      review={data.review}
    />
  );
}
