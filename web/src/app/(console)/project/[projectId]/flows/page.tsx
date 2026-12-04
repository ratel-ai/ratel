import { notFound } from "next/navigation";
import { FlowsView } from "@/components/console/flows/FlowsView";
import { getProjectScope } from "@/lib/console/scope/project-scope";
import { isDbConfigured } from "@/lib/platform/db/client";
import { flowsOn } from "@/lib/platform/flows-flag";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { loadFlowsPage } from "@/lib/views/flows/load";
import { parseFlowIndex } from "@/lib/views/flows/paths";

export const dynamic = "force-dynamic";
export const metadata = { title: "Flows" };

/**
 * Insights, Flows (RAT-1787): every run as the steps its traces show, with no project kind.
 * 404 unless `flows` (`FF_FLOWS`) is on for the project, off by default.
 */
export default async function FlowsPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (!isDbConfigured()) notFound();
  const { projectId } = await params;
  const { project, organization } = await getProjectScope(projectId);
  if (!(await flowsOn({ projectId: project.id, organizationId: organization.id }))) notFound();

  const model = await loadOrFallback({
    operation: "flows_page",
    distinctId: `project:${project.id}`,
    fallback: { state: "unavailable" as const, projectId: project.id },
    load: () => loadFlowsPage(project.id),
  });
  const shapes = model.state === "ready" ? model.shapes.length : 0;
  const selected = parseFlowIndex((await searchParams).flow, shapes);
  return <FlowsView model={model} now={new Date().toISOString()} selected={selected} />;
}
