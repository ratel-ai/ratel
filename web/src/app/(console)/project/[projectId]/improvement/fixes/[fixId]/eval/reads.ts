import { notFound } from "next/navigation";
import { cache } from "react";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { dbConfigured } from "@/lib/platform/db/request";
import { loadEvalGatePage } from "@/lib/views/eval-gate/page-model";
import { loadFixContext } from "@/lib/views/eval-gate/service";
import { fixIdFromSegment } from "@/lib/views/eval-gate/view";

/**
 * One fix's eval gate, once per request (React `cache`): the page reads it in the header's title,
 * the header's action and the body, each in its own Suspense. Not found without a database, for a
 * fix id that is not one, or for a fix with neither a fix nor an eval behind it.
 */
export const readFixEval = cache(async (projectId: string, segment: string) => {
  if (!(await dbConfigured())) notFound();
  const { project, user } = await requireProjectScope(projectId);
  const fixId = fixIdFromSegment(segment);
  if (!/^(rewrite|craft|issue|intent|ability):\S{1,200}$/.test(fixId)) notFound();
  const fix = await loadFixContext(project.id, fixId);
  const model = await loadEvalGatePage(
    project.id,
    fixId,
    fix?.fix ?? null,
    undefined,
    user.externalId,
  );
  if (!fix && !model.set) notFound();
  return model;
});
