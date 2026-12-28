import { Page, PageBody } from "@ratel/design-system/page-header";
import type { ReactNode } from "react";
import { SandboxName, SandboxTabs } from "@/components/console/sandboxes/SandboxHeader";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { sandboxesCrumbs } from "@/lib/console/crumbs";

/**
 * A sandbox's sections share one header: the crumb to Sandboxes, the sandbox's name and its
 * sections as tabs, all from the address, so the layout draws it at once and a tab switch keeps
 * it. Each section's page renders in the body, in a Suspense of its own.
 */
export default function SandboxLayout({ children }: { children: ReactNode }) {
  return (
    <Page>
      <ConsoleHeader crumbs={sandboxesCrumbs()} title={<SandboxName />} tabs={<SandboxTabs />} />
      <PageBody wide>{children}</PageBody>
    </Page>
  );
}
