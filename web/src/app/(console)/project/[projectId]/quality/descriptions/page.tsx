import { Page, PageBody } from "@ratel/design-system/page-header";
import { Suspense } from "react";
import { QUALITY_TITLE } from "@/components/console/quality/QualityFrame";
import {
  QualityBody,
  type QualityRoute,
  qualityHeaderParts,
} from "@/components/console/quality/QualityPage";
import { QualitySkeleton } from "@/components/console/quality/QualitySkeleton";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { catalogCrumbs } from "@/lib/console/crumbs";

export const metadata = { title: "Quality descriptions" };

/**
 * Quality v2, Descriptions: how often the right tool is found, and the
 * searchable-description rewrites that would find it more often, to apply,
 * dismiss or revert. `?tool=<toolId>` opens one tool, `?peek=rewrite:<id>` one
 * rewrite: the address Fixes and Agent health link to for a description update.
 *
 * Synchronous: the page draws its header (title and crumbs at once, the headline, the menus
 * and the tab counts each in a small Suspense), then the tab's body in its own.
 */
export default function QualityDescriptionsPage(props: QualityRoute) {
  return (
    <Page>
      <ConsoleHeader
        title={QUALITY_TITLE}
        crumbs={catalogCrumbs()}
        {...qualityHeaderParts("descriptions", props)}
      />
      <PageBody wide>
        <Suspense fallback={<QualitySkeleton />}>
          {props.params.then(({ projectId }) => (
            <QualityBody
              projectId={projectId}
              tab="descriptions"
              searchParams={props.searchParams}
            />
          ))}
        </Suspense>
      </PageBody>
    </Page>
  );
}
