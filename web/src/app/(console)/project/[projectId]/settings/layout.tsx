import { cacheLife } from "next/cache";
import { type ReactNode, Suspense } from "react";
import { SettingsFrameSkeleton } from "@/components/console/settings/SettingsFrame";
import { SettingsShell } from "@/components/console/settings/SettingsShell";
import { PROJECT_SETTINGS_TAB_LABELS } from "@/components/console/settings/SettingsSkeleton";
import { CLIENT_CACHE_LIFE, clientCacheOn } from "@/lib/console/client-cache";
import { findProjectScope } from "@/lib/console/scope/project-scope";
import { projectSettingsTabs } from "@/lib/console/settings/tabs";
import { dbConfigured } from "@/lib/platform/db/request";
import { piiRedactionOffForAll, piiRedactionOn } from "@/lib/platform/pii-redaction-flag";

/**
 * Project settings share one frame, so a section switch keeps it and loads only the section: the
 * shell (a section list and a panel). Without a database each tab says so on its own page. The Privacy section is there only where PII Redaction is available.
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
  const { projectId } = await params;
  const privacy = (await clientCacheOn({ projectId }))
    ? await privateSettingsPrivacy(projectId)
    : await settingsPrivacy(projectId);
  if (privacy === null) return children;
  return (
    <SettingsShell label="Project settings" sections={projectSettingsTabs(projectId, { privacy })}>
      {children}
    </SettingsShell>
  );
}

/** Whether the Privacy section shows; null without a database. */
async function settingsPrivacy(projectId: string): Promise<boolean | null> {
  if (!(await dbConfigured())) return null;
  // Off for every project: no project is read for the tab.
  const scope = piiRedactionOffForAll()
    ? null
    : await findProjectScope(projectId).catch(() => null);
  return scope
    ? await piiRedactionOn({ projectId: scope.project.id, organizationId: scope.organization.id })
    : false;
}

/** The same from a private cache (`clientCache`), so a prefetch of a Settings page reaches it. */
async function privateSettingsPrivacy(projectId: string): Promise<boolean | null> {
  "use cache: private";
  cacheLife(CLIENT_CACHE_LIFE);
  return settingsPrivacy(projectId);
}
