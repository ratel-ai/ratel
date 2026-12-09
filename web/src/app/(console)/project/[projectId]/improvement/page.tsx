import { permanentRedirect } from "next/navigation";
import { Suspense } from "react";
import { FixesSkeleton } from "@/components/console/fixes/FixesSkeleton";
import { fixHref } from "@/lib/views/fixes/href";

type ImprovementsIndexPageProps = {
  params: Promise<{ projectId: string }>;
};

/**
 * Improvements has no index page of its own any more: Fixes is the one list
 * of what to change, and Agent health, Quality and Adaptive ranking each have
 * their own rail item. An old link here (including `/explore?tab=intents` or
 * `?tab=suggestions`, which the legacy redirects send to this path) lands on
 * Fixes; the retired parameters are dropped.
 *
 * The rail's Improvements row and every Improvements crumb lead here, so a click shows Fixes'
 * skeleton at once while the redirect is decided.
 */
export default function ImprovementsIndexPage(props: ImprovementsIndexPageProps) {
  return (
    <Suspense fallback={<FixesSkeleton />}>
      <ImprovementsIndexPageContent {...props} />
    </Suspense>
  );
}

async function ImprovementsIndexPageContent({
  params,
}: ImprovementsIndexPageProps): Promise<never> {
  const { projectId } = await params;
  permanentRedirect(fixHref(projectId));
}
