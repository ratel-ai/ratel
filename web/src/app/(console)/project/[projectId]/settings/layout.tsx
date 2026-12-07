import type { ReactNode } from "react";
import { SettingsChrome } from "@/components/console/settings/SettingsChrome";
import { findProjectScope } from "@/lib/console/scope/project-scope";
import { projectSettingsTabs } from "@/lib/console/settings/tabs";
import { isDbConfigured } from "@/lib/platform/db/client";
import { piiRedactionOffForAll, piiRedactionOn } from "@/lib/platform/pii-redaction-flag";
import { repositoriesEnabledForProject } from "@/lib/views/repositories";

/**
 * Project settings share one frame, so a section switch keeps it and loads only the section: with
 * `githubRepositories` on, the shell (a section list and a panel), else the header and its URL tabs. Without a database each tab says so on
 * its own page. The Privacy section is there only where PII Redaction is available.
 */
export default async function ProjectSettingsLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ projectId: string }>;
}) {
  if (!isDbConfigured()) return children;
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
