"use client";

import { TextPlaceholder } from "@ratel/design-system/states";
import { TabNav, TabNavSkeleton } from "@ratel/design-system/tabs";
import { useConsoleLocation } from "@/components/console/shell/console-location";
import { type SandboxSection, sandboxHref } from "@/lib/views/sandboxes/paths";
import { SANDBOX_SECTIONS } from "./SandboxesSkeletons";

/**
 * The parts of a sandbox's header that come from its address: its name and its sections as tabs.
 * The sandbox's layout draws them once for every section, from the address the shell has, so they
 * show on the click; outside the shell (a prerender) they hold their place until it is there.
 */

/** The project and the sandbox of a sandbox's address, and its section. */
export function sandboxAddress(
  pathname: string | undefined,
): { projectId: string; name: string; section: SandboxSection } | null {
  const match = pathname?.match(/^\/project\/([^/]+)\/sandboxes\/([^/]+)(?:\/([^/]+))?\/?$/);
  if (!match?.[1] || !match[2]) return null;
  const section =
    SANDBOX_SECTIONS.find((tab) => tab.section === match[3])?.section ??
    (match[3] ? null : "playground");
  if (!section) return null;
  return {
    projectId: decodeURIComponent(match[1]),
    name: decodeURIComponent(match[2]),
    section,
  };
}

/** The sandbox's name, the header's title. */
export function SandboxName() {
  const address = sandboxAddress(useConsoleLocation().pathname);
  return address ? address.name : <TextPlaceholder className="w-48" />;
}

/** The sandbox's sections, this one selected. */
export function SandboxTabs() {
  const address = sandboxAddress(useConsoleLocation().pathname);
  if (!address)
    return (
      <TabNavSkeleton
        label="Sandbox sections"
        labels={SANDBOX_SECTIONS.map(({ label }) => label)}
        active={-1}
      />
    );
  return (
    <TabNav
      label="Sandbox sections"
      tabs={SANDBOX_SECTIONS.map(({ section, label }) => ({
        href: sandboxHref(address.projectId, address.name, section),
        label,
        exact: section === "playground",
      }))}
    />
  );
}
