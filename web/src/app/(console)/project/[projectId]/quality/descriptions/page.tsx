import { Suspense } from "react";
import { QualityPage } from "@/components/console/quality/QualityPage";
import { QualitySkeleton } from "@/components/console/quality/QualitySkeleton";
import { QualityUnavailable } from "@/components/console/quality/states";
import { dbConfigured } from "@/lib/platform/db/request";

export const metadata = { title: "Quality descriptions" };

type QualityDescriptionsPageProps = {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/**
 * Quality v2, Descriptions: how often the right tool is found, and the
 * searchable-description rewrites that would find it more often, to apply,
 * dismiss or revert. `?tool=<toolId>` opens one tool, `?peek=rewrite:<id>` one
 * rewrite: the address Fixes and Agent health link to for a description update.
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function QualityDescriptionsPage(props: QualityDescriptionsPageProps) {
  return (
    <Suspense fallback={<QualitySkeleton />}>
      <QualityDescriptionsPageContent {...props} />
    </Suspense>
  );
}

async function QualityDescriptionsPageContent({
  params,
  searchParams,
}: QualityDescriptionsPageProps) {
  if (!(await dbConfigured())) return <QualityUnavailable />;
  const [{ projectId }, query] = await Promise.all([params, searchParams]);
  return <QualityPage projectId={projectId} tab="descriptions" searchParams={query} />;
}
