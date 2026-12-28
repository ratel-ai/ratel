import { Page } from "@ratel/design-system/page-header";
import { Suspense } from "react";
import { PromptsCatalog } from "@/components/console/catalog/agent-config/ConfigPages";
import { CatalogSkeleton } from "@/components/console/catalog/CatalogSkeleton";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { dbConfigured } from "@/lib/platform/db/request";
import { loadPrompts } from "@/lib/views/agent-config/load";

export const metadata = { title: "Prompts" };

type PromptsCatalogPageProps = {
  params: Promise<{ projectId: string }>;
};

/**
 * `/catalogs/prompts`: the project's prompts (ADR-0019).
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
  const { project } = await requireProjectScope(projectId);
  const prompts = await loadPrompts(project.id);
  return (
    <Page>
      <PromptsCatalog projectId={project.id} now={new Date().toISOString()} prompts={prompts} />
    </Page>
  );
}
