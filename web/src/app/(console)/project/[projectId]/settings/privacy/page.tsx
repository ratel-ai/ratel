import { notFound } from "next/navigation";
import { Suspense } from "react";
import { PiiRedactionSection } from "@/components/console/settings/PiiRedactionSection";
import { SettingsSkeleton } from "@/components/console/settings/SettingsSkeleton";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { dbConfigured } from "@/lib/platform/db/request";
import { piiRedactionOffForAll, piiRedactionOn } from "@/lib/platform/pii-redaction-flag";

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
      <DatabaseUnavailableNotice>
        Privacy settings become available once setup finishes.
      </DatabaseUnavailableNotice>
    );
  }
  // Off for every project: not found before any project is read.
  if (piiRedactionOffForAll()) notFound();
  const scope = await requireProjectScope((await params).projectId);
  const available = await piiRedactionOn({
    projectId: scope.project.id,
    organizationId: scope.organization.id,
  });
  if (!available) notFound();
  return <PiiRedactionSection scope={scope} />;
}
