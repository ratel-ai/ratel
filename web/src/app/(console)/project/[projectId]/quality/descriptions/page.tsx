import { QualityPage } from "@/components/console/quality/QualityPage";
import { QualityUnavailable } from "@/components/console/quality/states";
import { dbConfigured } from "@/lib/platform/db/request";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

export const metadata = { title: "Quality descriptions" };

/**
 * Quality v2, Descriptions: how often the right tool is found, and the
 * searchable-description rewrites that would find it more often, to apply,
 * dismiss or revert. `?tool=<toolId>` opens one tool, `?peek=rewrite:<id>` one
 * rewrite: the address Fixes and Agent health link to for a description update.
 */
export default async function QualityDescriptionsPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (!(await dbConfigured())) return <QualityUnavailable />;
  const [{ projectId }, query] = await Promise.all([params, searchParams]);
  return <QualityPage projectId={projectId} tab="descriptions" searchParams={query} />;
}
