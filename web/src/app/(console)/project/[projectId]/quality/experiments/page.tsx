import { Suspense } from "react";
import { QualityPage } from "@/components/console/quality/QualityPage";
import { QualitySkeleton } from "@/components/console/quality/QualitySkeleton";
import { QualityUnavailable } from "@/components/console/quality/states";
import { dbConfigured } from "@/lib/platform/db/request";

export const metadata = { title: "Quality experiments" };

type QualityExperimentsPageProps = {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/**
 * Quality v2, Experiments: calibrations in plain words.
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function QualityExperimentsPage(props: QualityExperimentsPageProps) {
  return (
    <Suspense fallback={<QualitySkeleton />}>
      <QualityExperimentsPageContent {...props} />
    </Suspense>
  );
}

async function QualityExperimentsPageContent({
  params,
  searchParams,
}: QualityExperimentsPageProps) {
  if (!(await dbConfigured())) return <QualityUnavailable />;
  const [{ projectId }, query] = await Promise.all([params, searchParams]);
  return <QualityPage projectId={projectId} tab="experiments" searchParams={query} />;
}
