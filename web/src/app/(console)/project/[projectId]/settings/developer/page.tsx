import { DeveloperSettings } from "@/components/console/settings/DeveloperSettings";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import type { SearchParamsRecord } from "@/lib/console/settings/tabs";
import { dbConfigured } from "@/lib/platform/db/request";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

export const metadata = { title: "Developer" };

/**
 * Settings > Developer: SDK events (DESIGN.md: Runtime events become
 * Settings > Developer > SDK events). Gated like the page it replaced, which
 * now redirects here with its filters.
 */
export default async function DeveloperSettingsPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<SearchParamsRecord>;
}) {
  if (!(await dbConfigured())) {
    return (
      <DatabaseUnavailable title="Settings">
        SDK events become available once setup finishes.
      </DatabaseUnavailable>
    );
  }
  const [{ projectId }, search] = await Promise.all([params, searchParams]);
  return <DeveloperSettings projectId={projectId} searchParams={search} />;
}
