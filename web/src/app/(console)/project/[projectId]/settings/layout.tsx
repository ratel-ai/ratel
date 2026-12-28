import { Page } from "@ratel/design-system/page-header";
import { type ReactNode, Suspense } from "react";
import {
  SETTINGS_TITLE,
  SettingsFrame,
  SettingsNavSkeleton,
} from "@/components/console/settings/SettingsFrame";
import { SettingsNav, SettingsPanelHeading } from "@/components/console/settings/SettingsShell";
import { PROJECT_SETTINGS_TAB_LABELS } from "@/components/console/settings/SettingsSkeleton";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { findProjectScope } from "@/lib/console/scope/project-scope";
import { projectSettingsTabs } from "@/lib/console/settings/tabs";
import { dbConfigured } from "@/lib/platform/db/request";
import { piiRedactionOffForAll, piiRedactionOn } from "@/lib/platform/pii-redaction-flag";

/** Every section a project's settings can have: the panel names the current one from the address. */
const ALL_SECTIONS = projectSettingsTabs("", { privacy: true });

/**
 * Project settings share one frame, so a section switch keeps it and loads only the section. The
 * layout draws the header and the frame at once; only the section list waits, in its own
 * Suspense, on the project's flags (Privacy is there only where PII Redaction is available). The
 * page renders in the panel without waiting on the list. Without a database each page says so in
 * the panel.
 */
export default function ProjectSettingsLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ projectId: string }>;
}) {
  return (
    <Page>
      <ConsoleHeader title={SETTINGS_TITLE} />
      <SettingsFrame
        nav={
          <Suspense
            fallback={
              <SettingsNavSkeleton labels={PROJECT_SETTINGS_TAB_LABELS} label="Project settings" />
            }
          >
            {params.then(({ projectId }) => (
              <ProjectSettingsNav projectId={projectId} />
            ))}
          </Suspense>
        }
        heading={<SettingsPanelHeading sections={ALL_SECTIONS} />}
      >
        {children}
      </SettingsFrame>
    </Page>
  );
}

async function ProjectSettingsNav({ projectId }: { projectId: string }) {
  // Off for every project, or no database: no project is read for the tab.
  const scope =
    piiRedactionOffForAll() || !(await dbConfigured())
      ? null
      : await findProjectScope(projectId).catch(() => null);
  const privacy = scope
    ? await piiRedactionOn({ projectId: scope.project.id, organizationId: scope.organization.id })
    : false;
  return (
    <SettingsNav label="Project settings" sections={projectSettingsTabs(projectId, { privacy })} />
  );
}
