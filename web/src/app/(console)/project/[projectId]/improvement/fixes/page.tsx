import { Suspense } from "react";
import { loadFixesPage } from "@/app/(console)/project/[projectId]/improvement/fixes/data";
import { FixesNoDatabase, FixesPage } from "@/components/console/fixes/FixesPage";
import { FixesSkeleton } from "@/components/console/fixes/FixesSkeleton";
import { projectRevamp } from "@/lib/console/scope/project-revamp";

export const metadata = { title: "Fixes" };

type FixesRouteProps = { params: Promise<{ projectId: string }> };

/**
 * Improvements, Fixes: one list of the changes that would make the agent
 * better, whatever found them. Filters (`?kind=`, `?task=`, `?tool=`,
 * `?topic=`, `?release=`) and the open fix (`?peek=`) live in the URL and are read on
 * the client. Owned (ADR-0004): no Cloud flag gate; the task simulation links
 * need `evalGate` (the eval badges).
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function FixesRoute(props: FixesRouteProps) {
  return (
    <Suspense fallback={<FixesSkeleton />}>
      <FixesRouteContent {...props} />
    </Suspense>
  );
}

async function FixesRouteContent({ params }: FixesRouteProps) {
  const { projectId } = await params;
  const data = await loadFixesPage(projectId);
  if (data.kind === "no-db") return <FixesNoDatabase />;
  return (
    <FixesPage
      projectId={data.projectId}
      model={data.model}
      now={data.now}
      evalBadges={data.evalBadges}
      shipped={data.shipped}
      taskSimulations={data.evalBadges !== null}
      progress={data.progress}
      releases={data.releases}
      revamp={await projectRevamp(data.projectId)}
    />
  );
}
