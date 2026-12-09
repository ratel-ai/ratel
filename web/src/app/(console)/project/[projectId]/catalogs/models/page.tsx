import { Page } from "@ratel/design-system/page-header";
import { notFound } from "next/navigation";
import { ModelsCatalog } from "@/components/console/catalog/agent-config/ConfigPages";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { agentConfigEnabledForProject } from "@/lib/catalog/agent-config/gate";
import { dbConfigured } from "@/lib/platform/db/request";
import { getProjectById } from "@/lib/platform/projects/queries";
import { getSessionContext } from "@/lib/platform/session";
import { loadModelsPage } from "@/lib/views/agent-config/load";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

export const metadata = { title: "Models" };

/** `/catalogs/models`: the project's model settings, behind `agentConfig` (ADR-0019). */
export default async function ModelsCatalogPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  if (!(await dbConfigured())) {
    return (
      <DatabaseUnavailable title="Models">
        Models become available once setup finishes.
      </DatabaseUnavailable>
    );
  }
  const { projectId } = await params;
  if (!(await getSessionContext())) notFound();
  // The project layout already checked the reader may see the project (a member of its organization).
  const project = await getProjectById(projectId);
  if (!project || !(await agentConfigEnabledForProject(project.id))) notFound();
  const data = await loadModelsPage(project.id);
  return (
    <Page>
      <ModelsCatalog projectId={project.id} now={new Date().toISOString()} data={data} />
    </Page>
  );
}
