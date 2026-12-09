import { QualityPage } from "@/components/console/quality/QualityPage";
import { QualityUnavailable } from "@/components/console/quality/states";
import { dbConfigured } from "@/lib/platform/db/request";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

export const metadata = { title: "Quality experiments" };

/** Quality v2, Experiments: calibrations in plain words. */
export default async function QualityExperimentsPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (!(await dbConfigured())) return <QualityUnavailable />;
  const [{ projectId }, query] = await Promise.all([params, searchParams]);
  return <QualityPage projectId={projectId} tab="experiments" searchParams={query} />;
}
