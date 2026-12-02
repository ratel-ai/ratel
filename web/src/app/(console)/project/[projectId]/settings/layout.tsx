import { type ReactNode, Suspense } from "react";
import { SettingsFrame, SettingsFrameSkeleton } from "@/components/console/settings/SettingsFrame";
import { PROJECT_SETTINGS_TAB_LABELS } from "@/components/console/settings/SettingsSkeleton";
import { projectTabs } from "@/lib/console/settings/project-tabs";
import { isDbConfigured } from "@/lib/platform/db/client";

/**
 * Project settings share one header and its URL tabs, so a tab switch keeps
 * the header and loads only the tab. Without a database each tab says so on
 * its own page.
 *
 * Synchronous, so a click into Settings draws the real header at once (its
 * tabs' labels, not yet links: the frame does not know which tab is shown, nor
 * whether Notifications joins them, until it knows the project) while the
 * frame waits on the request.
 */
export default function ProjectSettingsLayout(props: Parameters<typeof ProjectSettingsFrame>[0]) {
  if (!isDbConfigured()) return props.children;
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
  const { projectId } = await params;
  return (
    <SettingsFrame label="Project settings" tabs={await projectTabs(projectId)}>
      {children}
    </SettingsFrame>
  );
}
