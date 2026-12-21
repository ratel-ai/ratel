import { Page, PageHeader } from "@ratel/design-system/page-header";
import { TabNavSkeleton } from "@ratel/design-system/tabs";
import type { ReactNode } from "react";

/** The Settings pages' one title, drawn by their layouts. */
export const SETTINGS_TITLE = "Settings";

/** The panel's heading names it for assistive tech (`SettingsPanelHeading`). */
export const SETTINGS_PANEL_TITLE_ID = "settings-panel-title";

/**
 * The Settings pages' frame, under the header the layout draws (DESIGN.md, Layout): the sections
 * as a vertical list on the left (`nav`, which waits on the reader's flags and role in its own
 * Suspense) and one bordered panel on the right whose heading names the current section over the
 * page. The page renders at once inside the panel: it does not wait on the list.
 */
export function SettingsFrame({
  nav,
  heading,
  children,
}: {
  nav: ReactNode;
  heading: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex w-full max-w-[90rem] flex-col gap-6 px-6 py-8 lg:flex-row lg:gap-8 lg:px-8">
      <div className="lg:w-56 lg:shrink-0">{nav}</div>
      <section
        aria-labelledby={SETTINGS_PANEL_TITLE_ID}
        className="min-w-0 flex-1 rounded-lg border border-line bg-raised p-6"
      >
        {heading}
        {/* The page's own body: the panel owns the padding and the width, and one line of help. */}
        <div className="[&_[data-help-extra]]:hidden *:data-[slot=page-body]:max-w-none *:data-[slot=page-body]:p-0 lg:*:data-[slot=page-body]:p-0">
          {children}
        </div>
      </section>
    </div>
  );
}

/**
 * The section list before the layout knows the reader's flags and role: the labels every reader
 * gets, in place, not yet links, each with its icon's room so nothing moves when the list lands.
 */
export function SettingsNavSkeleton({
  labels,
  label,
}: {
  labels: readonly ReactNode[];
  label: string;
}) {
  return (
    <div
      role="status"
      aria-label={`${label}, loading`}
      className="flex gap-1 overflow-x-auto lg:flex-col lg:overflow-visible"
    >
      {labels.map((text, index) => (
        <span
          // The labels are fixed and never move: their order is their identity.
          // biome-ignore lint/suspicious/noArrayIndexKey: a label may be a node.
          key={index}
          className="flex h-8 shrink-0 items-center gap-2.5 rounded-md px-2.5 text-sm whitespace-nowrap text-fg-muted"
        >
          <span aria-hidden className="size-4 shrink-0" />
          {text}
        </span>
      ))}
    </div>
  );
}

/**
 * The settings header and tabs for a settings page drawn outside the settings layouts (the
 * Repositories tab's gate): the real title and the tabs' labels in place, not yet links. `active`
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
