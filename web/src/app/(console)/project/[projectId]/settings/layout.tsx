import { type ReactNode, Suspense } from "react";
import { SettingsFrameSkeleton } from "@/components/console/settings/SettingsFrame";
import { SettingsShell } from "@/components/console/settings/SettingsShell";
import { PROJECT_SETTINGS_TAB_LABELS } from "@/components/console/settings/SettingsSkeleton";
import { projectSettingsTabs } from "@/lib/console/settings/tabs";
import { dbConfigured } from "@/lib/platform/db/request";

/**
 * Project settings share one frame, so a section switch keeps it and loads only the section: the
 * shell (a section list and a panel). Without a database each tab says so on its own page.
 *
 * Synchronous, so a click into Settings draws the real header at once (the tabs every project has,
 * not yet links) while the frame checks the database at request time.
 */
export default function ProjectSettingsLayout(props: Parameters<typeof ProjectSettingsFrame>[0]) {
  return (
    <Suspense
      fallback={
        <SettingsFrameSkeleton labels={PROJECT_SETTINGS_TAB_LABELS} label="Project settings" />
      }
    >
      <ProjectSettingsFrame {...props} />
    </Suspense>
  );
}

async function ProjectSettingsFrame({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ projectId: string }>;
}) {
  if (!(await dbConfigured())) return children;
  const { projectId } = await params;
  return (
    <SettingsShell label="Project settings" sections={projectSettingsTabs(projectId)}>
      {children}
    </SettingsShell>
  );
}
