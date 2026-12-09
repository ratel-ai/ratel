import { Page } from "@ratel/design-system/page-header";
import { notFound } from "next/navigation";
import { PromptsCatalog } from "@/components/console/catalog/agent-config/ConfigPages";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { agentConfigEnabledForProject } from "@/lib/catalog/agent-config/gate";
import { isDbConfigured } from "@/lib/platform/db/client";
import { getProjectById } from "@/lib/platform/projects/queries";
import { getSessionContext } from "@/lib/platform/session";
import { loadPrompts } from "@/lib/views/agent-config/load";

export const metadata = { title: "Prompts" };

/** `/catalogs/prompts`: the project's prompts, behind `agentConfig` (ADR-0019). */
export default async function PromptsCatalogPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  if (!isDbConfigured()) {
    return (
      <DatabaseUnavailable title="Prompts">
        Prompts become available once setup finishes.
      </DatabaseUnavailable>
    );
  }
  const { projectId } = await params;
  if (!(await getSessionContext())) notFound();
  // The project layout already checked the reader may see the project (a member of its organization).
  const project = await getProjectById(projectId);
  if (!project || !(await agentConfigEnabledForProject(project.id))) notFound();
  const prompts = await loadPrompts(project.id);
  return (
    <Page>
      <PromptsCatalog projectId={project.id} now={new Date().toISOString()} prompts={prompts} />
    </Page>
  );
}
