import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import type { ReactNode } from "react";
import { alertsCrumbs } from "@/lib/console/crumbs";

/** What an alert is, under the Alerts and New alert titles. */
export const ALERTS_DESCRIPTION =
  "A message when a metric crosses a threshold, and one when it recovers.";

/** New alert's header and body. Without a project id (its skeleton) the crumb is plain text. */
export function NewAlertFrame({
  projectId,
  children,
}: {
  projectId?: string;
  children: ReactNode;
}) {
  return (
    <Page>
      <PageHeader
        crumbs={alertsCrumbs(projectId)}
        title="New alert"
        description={ALERTS_DESCRIPTION}
      />
      <PageBody>{children}</PageBody>
    </Page>
  );
}
