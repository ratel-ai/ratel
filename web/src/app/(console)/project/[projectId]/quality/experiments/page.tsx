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

export const metadata = { title: "Quality experiments" };

/**
 * Quality v2, Experiments: calibrations in plain words.
 *
 * Synchronous: the page draws its header (title and crumbs at once, the headline, the menus
 * and the tab counts each in a small Suspense), then the tab's body in its own.
 */
export default function QualityExperimentsPage(props: QualityRoute) {
  return (
    <Page>
      <ConsoleHeader
        title={QUALITY_TITLE}
        crumbs={catalogCrumbs()}
        {...qualityHeaderParts("experiments", props)}
      />
      <PageBody wide>
        <Suspense fallback={<QualitySkeleton />}>
          {props.params.then(({ projectId }) => (
            <QualityBody
              projectId={projectId}
              tab="experiments"
              searchParams={props.searchParams}
            />
          ))}
        </Suspense>
      </PageBody>
    </Page>
  );
}
