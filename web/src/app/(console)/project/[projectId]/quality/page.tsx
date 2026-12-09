import { Suspense } from "react";
import { QualityPage } from "@/components/console/quality/QualityPage";
import { QualitySkeleton } from "@/components/console/quality/QualitySkeleton";
import { QualityUnavailable } from "@/components/console/quality/states";
import { dbConfigured } from "@/lib/platform/db/request";

export const metadata = { title: "Quality" };

type QualityMissesPageProps = {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/**
 * Quality v2, Misses: searches where the right tool was not ranked first.
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function QualityMissesPage(props: QualityMissesPageProps) {
  return (
    <Suspense fallback={<QualitySkeleton />}>
      <QualityMissesPageContent {...props} />
    </Suspense>
  );
}

async function QualityMissesPageContent({ params, searchParams }: QualityMissesPageProps) {
  if (!(await dbConfigured())) return <QualityUnavailable />;
  const [{ projectId }, query] = await Promise.all([params, searchParams]);
  return <QualityPage projectId={projectId} tab="misses" searchParams={query} />;
}
