import { type ReactNode, Suspense } from "react";
import { SettingsFrameSkeleton } from "@/components/console/settings/SettingsFrame";
import { SettingsShell } from "@/components/console/settings/SettingsShell";
import { PROJECT_SETTINGS_TAB_LABELS } from "@/components/console/settings/SettingsSkeleton";
import { findProjectScope } from "@/lib/console/scope/project-scope";
import { projectSettingsTabs } from "@/lib/console/settings/tabs";
import { dbConfigured } from "@/lib/platform/db/request";
import { piiRedactionOffForAll, piiRedactionOn } from "@/lib/platform/pii-redaction-flag";
import { repositoriesEnabledForProject } from "@/lib/views/repositories";

/**
 * Project settings share one frame, so a section switch keeps it and loads only the section: the
 * shell, a section list and a panel (Gian's). Without a database each tab says so on its own page.
 * The Privacy section is there only where PII Redaction is available, and Repositories only with
 * `githubRepositories`.
 *
 * Synchronous, so a click into Settings draws the real header at once (the tabs every project has,
 * not yet links) while the frame checks the database at request time and learns the project's
 * sections.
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
  const repositories = await repositoriesEnabledForProject(projectId).catch(() => false);
  const scope = await findProjectScope(projectId).catch(() => null);
  // Off for every project: no project is read for the tab.
  const privacy =
    scope && !piiRedactionOffForAll()
      ? await piiRedactionOn({ projectId: scope.project.id, organizationId: scope.organization.id })
      : false;
  return (
    <SettingsShell
      label="Project settings"
      sections={projectSettingsTabs(projectId, { privacy, repositories })}
    >
      {children}
    </SettingsShell>
  );
}
