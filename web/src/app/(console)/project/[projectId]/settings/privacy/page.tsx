import { Suspense } from "react";
import { PiiRedactionSection } from "@/components/console/settings/PiiRedactionSection";
import { SettingsSkeleton } from "@/components/console/settings/SettingsSkeleton";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { dbConfigured } from "@/lib/platform/db/request";

export const metadata = { title: "Privacy" };

type PrivacySettingsPageProps = { params: Promise<{ projectId: string }> };

/**
 * Settings > Privacy: what the project redacts before its telemetry is stored.
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function PrivacySettingsPage(props: PrivacySettingsPageProps) {
  return (
    <Suspense fallback={<SettingsSkeleton variant="general" />}>
      <PrivacySettingsContent {...props} />
    </Suspense>
  );
}

async function PrivacySettingsContent({ params }: PrivacySettingsPageProps) {
  if (!(await dbConfigured())) {
    return (
      <DatabaseUnavailable title="Settings">
        Privacy settings become available once setup finishes.
      </DatabaseUnavailable>
    );
  }
  const scope = await requireProjectScope((await params).projectId);
  return <PiiRedactionSection scope={scope} />;
}
