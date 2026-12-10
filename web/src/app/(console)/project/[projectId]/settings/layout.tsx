import { type ReactNode, Suspense } from "react";
import { SettingsChrome } from "@/components/console/settings/SettingsChrome";
import { SettingsFrameSkeleton } from "@/components/console/settings/SettingsFrame";
import { PROJECT_SETTINGS_TAB_LABELS } from "@/components/console/settings/SettingsSkeleton";
import { findProjectScope } from "@/lib/console/scope/project-scope";
import { projectSettingsTabs } from "@/lib/console/settings/tabs";
import { dbConfigured } from "@/lib/platform/db/request";
import { piiRedactionOffForAll, piiRedactionOn } from "@/lib/platform/pii-redaction-flag";
import { repositoriesEnabledForProject } from "@/lib/views/repositories";

/**
 * Project settings share one frame, so a section switch keeps it and loads only the section: with
 * `githubRepositories` on, the shell (a section list and a panel), else the header and its URL tabs. Without a database each tab says so on
 * its own page. The Privacy section is there only where PII Redaction is available.
 *
 * Synchronous, so a click into Settings draws the real header at once (the tabs every project has,
 * not yet links) while the frame checks the database at request time and learns whether the
 * project has the repositories shell.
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
  // Off for every project: no project is read for the tab.
  const scope = piiRedactionOffForAll()
    ? null
    : await findProjectScope(projectId).catch(() => null);
  const privacy = scope
    ? await piiRedactionOn({ projectId: scope.project.id, organizationId: scope.organization.id })
    : false;
  return (
    <SettingsChrome
      shell={repositories}
      label="Project settings"
      sections={projectSettingsTabs(projectId, { privacy, repositories })}
    >
      {children}
    </SettingsChrome>
  );
}
