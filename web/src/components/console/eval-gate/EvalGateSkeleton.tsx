import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { Skeleton, TextPlaceholder } from "@ratel/design-system/states";
import { fixesCrumbs } from "@/lib/console/crumbs";
import { EVAL_GATE_DESCRIPTION } from "./EvalGatePage";

/**
 * A fix's eval gate while it loads: the page's own header (Improvements / Fixes and its one line)
 * with a placeholder only where the fix's name goes, then the numbers and the runs.
 */
export function FixEvalSkeleton() {
  return (
    <Page>
      <span role="status" className="sr-only">
        Loading the eval gate…
      </span>
      <PageHeader
        crumbs={fixesCrumbs()}
        title={<TextPlaceholder className="w-72" />}
        description={EVAL_GATE_DESCRIPTION}
      />
      <PageBody wide>
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-24 w-full" />
        <div className="flex flex-col gap-2">
          {Array.from({ length: 8 }, (_, index) => (
            <Skeleton key={index} className="h-9 w-full" />
          ))}
        </div>
      </PageBody>
    </Page>
  );
}
