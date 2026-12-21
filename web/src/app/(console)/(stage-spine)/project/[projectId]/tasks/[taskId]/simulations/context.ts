import { notFound } from "next/navigation";
import { cache } from "react";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { dbConfigured } from "@/lib/platform/db/request";
import { loadFixes } from "@/lib/views/fixes/load";
import { buildTaskDetail } from "@/lib/views/tasks/model";
import { loadTasksInputs } from "@/lib/views/tasks/page-model";

/**
 * Resolve page access before reading any simulation data. Owned (ADR-0004): the project comes
 * from the console scope; the stage spine is the env flag. Once per request: a page's header and
 * its body each ask for it.
 */
export const simulationPageContext = cache(async (projectId: string, taskId: string) => {
  if (!(await dbConfigured())) notFound();
  const { project, organization } = await requireProjectScope(projectId);
  const [inputs, fixes] = await Promise.all([
    loadTasksInputs(project.id),
    loadFixes({ projectId: project.id, organization }),
  ]);
  const task = buildTaskDetail(inputs, taskId, { fixes: fixes.open });
  if (!task) notFound();
  return { project, task, fixes: [...fixes.open, ...fixes.applied] };
});
