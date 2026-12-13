import { notFound } from "next/navigation";
import { Suspense } from "react";
import { EvalGatePage } from "@/components/console/eval-gate/EvalGatePage";
import { FixEvalSkeleton } from "@/components/console/eval-gate/EvalGateSkeleton";
import { revampForOrganization } from "@/lib/console/revamp-gate";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { dbConfigured } from "@/lib/platform/db/request";
import { evalGateEnabledFor } from "@/lib/views/eval-gate/gate";
import { loadEvalGatePage } from "@/lib/views/eval-gate/page-model";
import { loadFixContext } from "@/lib/views/eval-gate/service";
import { fixIdFromSegment } from "@/lib/views/eval-gate/view";

export const metadata = { title: "Eval gate" };

type FixEvalRouteProps = {
  params: Promise<{ projectId: string; fixId: string }>;
};

/**
 * One fix's eval gate (RC-46): the project's runs it is simulated on, what
 * each should do, and before and after. Behind `evalGate`; off, the page
 * does not exist. Owned (ADR-0004): the project comes from the console scope.
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function FixEvalRoute(props: FixEvalRouteProps) {
  return (
    <Suspense fallback={<FixEvalSkeleton />}>
      <FixEvalRouteContent {...props} />
    </Suspense>
  );
}

async function FixEvalRouteContent({ params }: FixEvalRouteProps) {
  if (!(await dbConfigured())) notFound();
  const { projectId, fixId: segment } = await params;
  const { project, organization, user } = await requireProjectScope(projectId);
  if (!(await evalGateEnabledFor(organization))) notFound();
  const fixId = fixIdFromSegment(segment);
  if (!/^(rewrite|craft|issue|intent):\S{1,200}$/.test(fixId)) notFound();
  const fix = await loadFixContext(project.id, fixId);
  const model = await loadEvalGatePage(
    project.id,
    fixId,
    fix?.fix ?? null,
    undefined,
    user.externalId,
  );
  if (!fix && !model.set) notFound();
  return <EvalGatePage model={model} revamp={await revampForOrganization(organization.id)} />;
}
