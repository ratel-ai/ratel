import { Suspense } from "react";
import { OrgGeneralSettings } from "@/components/console/org/OrgGeneralSettings";
import { OrgSkeleton } from "@/components/console/org/OrgSkeleton";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
import { composition } from "@/lib/composition";
import { dbConfigured } from "@/lib/platform/db/request";

export const metadata = { title: "Organization settings" };

type OrganizationSettingsPageProps = {
  params: Promise<{ orgSlug: string }>;
};

/** Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once. */
export default function OrganizationSettingsPage(props: OrganizationSettingsPageProps) {
  return (
    <Suspense fallback={<OrgSkeleton variant="settings" body />}>
      <OrganizationSettingsPageContent {...props} />
    </Suspense>
  );
}

async function OrganizationSettingsPageContent({ params }: OrganizationSettingsPageProps) {
  if (!(await dbConfigured())) {
    return (
      <DatabaseUnavailableNotice>
        Organization settings become available once setup finishes.
      </DatabaseUnavailableNotice>
    );
  }
  const [{ orgSlug }, ui] = await Promise.all([params, composition.ui?.()]);
  // The edition's own (rename for admins), or the read-only one.
  const General = ui?.OrganizationGeneralSettings ?? OrgGeneralSettings;
  return <General slug={orgSlug} />;
}
