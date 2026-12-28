import { Page } from "@ratel/design-system/page-header";
import { Suspense } from "react";
import { ModelsCatalog } from "@/components/console/catalog/agent-config/ConfigPages";
import { CatalogSkeleton } from "@/components/console/catalog/CatalogSkeleton";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { dbConfigured } from "@/lib/platform/db/request";
import { loadModelsPage } from "@/lib/views/agent-config/load";

export const metadata = { title: "Models" };

type ModelsCatalogPageProps = {
  params: Promise<{ projectId: string }>;
};

/**
 * `/catalogs/models`: the project's model settings (ADR-0019).
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function ModelsCatalogPage(props: ModelsCatalogPageProps) {
  return (
    <Suspense fallback={<CatalogSkeleton page="models" />}>
      <ModelsCatalogPageContent {...props} />
    </Suspense>
  );
}

async function ModelsCatalogPageContent({ params }: ModelsCatalogPageProps) {
  if (!(await dbConfigured())) {
    return (
      <DatabaseUnavailable title="Models">
        Models become available once setup finishes.
      </DatabaseUnavailable>
    );
  }
  const { projectId } = await params;
  const { project } = await requireProjectScope(projectId);
  const data = await loadModelsPage(project.id);
  return (
    <Page>
      <ModelsCatalog projectId={project.id} now={new Date().toISOString()} data={data} />
    </Page>
  );
}
