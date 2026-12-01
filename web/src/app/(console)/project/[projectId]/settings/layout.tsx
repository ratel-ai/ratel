import type { ReactNode } from "react";
import { SettingsShell } from "@/components/console/settings/SettingsShell";
import { projectSettingsTabs } from "@/lib/console/settings/tabs";
import { isDbConfigured } from "@/lib/platform/db/client";

/**
 * Project settings share one frame, so a section switch keeps it and loads only the section: the
 * shell (a section list and a panel). Without a database each tab says so on its own page.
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
  return (
    <SettingsShell label="Project settings" sections={projectSettingsTabs(projectId)}>
      {children}
    </SettingsShell>
  );
}
