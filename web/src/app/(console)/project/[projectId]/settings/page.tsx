import { Suspense } from "react";
import { GeneralSettings } from "@/components/console/settings/GeneralSettings";
import { SettingsSkeleton } from "@/components/console/settings/SettingsSkeleton";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
import { composition } from "@/lib/composition";
import { dbConfigured } from "@/lib/platform/db/request";

export const metadata = { title: "Project settings" };

type ProjectSettingsPageProps = {
  params: Promise<{ projectId: string }>;
};

/** Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once. */
export default function ProjectSettingsPage(props: ProjectSettingsPageProps) {
  return (
    <Suspense fallback={<SettingsSkeleton variant="general" />}>
      <ProjectSettingsPageContent {...props} />
    </Suspense>
  );
}

async function ProjectSettingsPageContent({ params }: ProjectSettingsPageProps) {
  if (!(await dbConfigured())) {
    return (
      <DatabaseUnavailableNotice>
        Settings become available once setup finishes.
      </DatabaseUnavailableNotice>
    );
  }
  const [{ projectId }, ui] = await Promise.all([params, composition.ui?.()]);
  const EditionSettings = ui?.ProjectGeneralSettings;
  return (
    <GeneralSettings projectId={projectId}>
      {EditionSettings ? <EditionSettings projectId={projectId} /> : null}
    </GeneralSettings>
  );
}
