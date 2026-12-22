import { Page, PageBody } from "@ratel/design-system/page-header";
import { Skeleton, TextPlaceholder } from "@ratel/design-system/states";
import { Suspense } from "react";
import {
  EVAL_GATE_DESCRIPTION,
  EvalGateActions,
  EvalGateBody,
  evalGateTitle,
} from "@/components/console/eval-gate/EvalGatePage";
import { FixEvalSkeleton } from "@/components/console/eval-gate/EvalGateSkeleton";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { fixesCrumbs } from "@/lib/console/crumbs";
import { readFixEval } from "./reads";

export const metadata = { title: "Eval gate" };

type FixEvalRouteProps = {
  params: Promise<{ projectId: string; fixId: string }>;
};

type FixEvalIds = { projectId: string; fixId: string };

/**
 * One fix's eval gate (RC-46): the project's runs it is simulated on, what
 * each should do, and before and after. Owned (ADR-0004): the project comes from the console
 * scope.
 *
 * Synchronous: the header (the crumb to Fixes and the one line at once, the fix's name and "Run
 * simulation" each in a small Suspense) and the body in its own, so a click shows the header
 * before any read.
 */
export default function FixEvalRoute({ params }: FixEvalRouteProps) {
  return (
    <Page>
      <ConsoleHeader
        crumbs={fixesCrumbs()}
        title={
          <Suspense fallback={<TextPlaceholder className="w-72" />}>
            {params.then((ids) => (
              <FixEvalTitle {...ids} />
            ))}
          </Suspense>
        }
        description={EVAL_GATE_DESCRIPTION}
        actions={
          <Suspense fallback={<Skeleton className="h-8 w-36" />}>
            {params.then((ids) => (
              <FixEvalActions {...ids} />
            ))}
          </Suspense>
        }
      />
      <PageBody wide>
        <Suspense fallback={<FixEvalSkeleton />}>
          {params.then((ids) => (
            <FixEvalBody {...ids} />
          ))}
        </Suspense>
      </PageBody>
    </Page>
  );
}

async function FixEvalTitle({ projectId, fixId }: FixEvalIds) {
  return evalGateTitle(await readFixEval(projectId, fixId));
}

async function FixEvalActions({ projectId, fixId }: FixEvalIds) {
  return <EvalGateActions model={await readFixEval(projectId, fixId)} />;
}

async function FixEvalBody({ projectId, fixId }: FixEvalIds) {
  return <EvalGateBody model={await readFixEval(projectId, fixId)} />;
}
