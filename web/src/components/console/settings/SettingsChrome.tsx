import type { ReactNode } from "react";
import type { SettingsSection } from "@/lib/console/settings/tabs";
import { SettingsFrame } from "./SettingsFrame";
import { SettingsShell } from "./SettingsShell";

/**
 * The one place the settings layouts choose their frame: the shell (a section list and a panel)
 * with `githubRepositories` on, else the tabbed frame as before.
 */
export function SettingsChrome({
  shell,
  sections,
  label,
  children,
}: {
  shell: boolean;
  sections: readonly SettingsSection[];
  label: string;
  children: ReactNode;
}) {
  return shell ? (
    <SettingsShell sections={sections} label={label}>
      {children}
    </SettingsShell>
  ) : (
    <SettingsFrame tabs={sections} label={label}>
      {children}
    </SettingsFrame>
  );
}
