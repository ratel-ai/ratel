import { Page, PageHeader } from "@ratel/design-system/page-header";
import { type TabLink, TabNav, TabNavSkeleton } from "@ratel/design-system/tabs";
import type { ReactNode } from "react";

/** The Settings pages' one title, also drawn by their skeletons. */
export const SETTINGS_TITLE = "Settings";

/**
 * The Settings pages' frame: one "Settings" header whose tabs
 * are URLs, then the tab. Rendered by the settings layouts, so switching tabs
 * keeps the header in place and only the tab's body loads.
 */
export function SettingsFrame({
  tabs,
  label,
  children,
}: {
  tabs: readonly TabLink[];
  /** Names the tab list for assistive tech: "Project settings". */
  label: string;
  children: ReactNode;
}) {
  return (
    <Page>
      <PageHeader title={SETTINGS_TITLE} tabs={<TabNav tabs={tabs} label={label} />} />
      {children}
    </Page>
  );
}

/**
 * The same frame before it knows its project or organization: the real title and the tabs'
 * labels in place, not yet links, so nothing in the header moves when the frame lands. `active`
 * is the tab shown, when the caller knows it (-1, none selected, when it does not).
 */
export function SettingsFrameSkeleton({
  labels,
  label,
  active = -1,
  children,
}: {
  labels: readonly ReactNode[];
  label: string;
  active?: number;
  children?: ReactNode;
}) {
  return (
    <Page>
      <PageHeader
        title={SETTINGS_TITLE}
        tabs={<TabNavSkeleton labels={labels} label={label} active={active} />}
      />
      {children ?? (
        <span role="status" className="sr-only">
          Loading settings…
        </span>
      )}
    </Page>
  );
}
