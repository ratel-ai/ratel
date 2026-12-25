import { Suspense } from "react";
import { DeveloperSettings } from "@/components/console/settings/DeveloperSettings";
import { SettingsSkeleton } from "@/components/console/settings/SettingsSkeleton";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
import type { SearchParamsRecord } from "@/lib/console/settings/tabs";
import { dbConfigured } from "@/lib/platform/db/request";

export const metadata = { title: "Developer" };

type DeveloperSettingsPageProps = {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<SearchParamsRecord>;
};

/**
 * Settings > Developer: SDK events (DESIGN.md: Runtime events become
 * Settings > Developer > SDK events). Gated like the page it replaced, which
 * now redirects here with its filters.
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function DeveloperSettingsPage(props: DeveloperSettingsPageProps) {
  return (
    <Suspense fallback={<SettingsSkeleton variant="developer" />}>
      <DeveloperSettingsPageContent {...props} />
    </Suspense>
  );
}

async function DeveloperSettingsPageContent({ params, searchParams }: DeveloperSettingsPageProps) {
  if (!(await dbConfigured())) {
    return (
      <DatabaseUnavailableNotice>
        SDK events become available once setup finishes.
      </DatabaseUnavailableNotice>
    );
  }
  const [{ projectId }, search] = await Promise.all([params, searchParams]);
  return <DeveloperSettings projectId={projectId} searchParams={search} />;
}
