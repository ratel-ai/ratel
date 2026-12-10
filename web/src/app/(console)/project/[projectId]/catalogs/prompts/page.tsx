import { Page } from "@ratel/design-system/page-header";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { PromptsCatalog } from "@/components/console/catalog/agent-config/ConfigPages";
import { CatalogSkeleton } from "@/components/console/catalog/CatalogSkeleton";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { agentConfigEnabledForProject } from "@/lib/catalog/agent-config/gate";
import { dbConfigured } from "@/lib/platform/db/request";
import { getProjectById } from "@/lib/platform/projects/queries";
import { getSessionContext } from "@/lib/platform/session";
import { loadPrompts } from "@/lib/views/agent-config/load";

export const metadata = { title: "Prompts" };

type PromptsCatalogPageProps = {
  params: Promise<{ projectId: string }>;
};

/**
 * `/catalogs/prompts`: the project's prompts, behind `agentConfig` (ADR-0019).
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function PromptsCatalogPage(props: PromptsCatalogPageProps) {
  return (
    <Suspense fallback={<CatalogSkeleton page="prompts" />}>
      <PromptsCatalogPageContent {...props} />
    </Suspense>
  );
}

async function PromptsCatalogPageContent({ params }: PromptsCatalogPageProps) {
  if (!(await dbConfigured())) {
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
