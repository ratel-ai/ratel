import { Page, PageBody } from "@ratel/design-system/page-header";
import { Suspense } from "react";
import { ModelsCatalog } from "@/components/console/catalog/agent-config/ConfigPages";
import { CatalogSkeleton } from "@/components/console/catalog/CatalogSkeleton";
import { NewItemButton } from "@/components/console/catalog/NewItemButton";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
import { catalogCrumbs } from "@/lib/console/crumbs";
import { loadModelsPage } from "@/lib/views/agent-config/load";
import { readCatalogScope } from "../reads";

export const metadata = { title: "Models" };

type ModelsCatalogPageProps = {
  params: Promise<{ projectId: string }>;
};

/**
 * `/catalogs/models`: the project's model settings (ADR-0019).
 *
 * Synchronous: the header (crumb, title, New model) draws at once, the table in its Suspense.
 */
export default function ModelsCatalogPage({ params }: ModelsCatalogPageProps) {
  return (
    <Page>
      <ConsoleHeader
        crumbs={catalogCrumbs()}
        title="Models"
        actions={<NewItemButton noun="model" />}
      />
      <Suspense fallback={<CatalogSkeleton page="models" />}>
        {params.then(({ projectId }) => (
          <ModelsBody projectId={projectId} />
        ))}
      </Suspense>
    </Page>
  );
}

async function ModelsBody({ projectId }: { projectId: string }) {
  const scope = await readCatalogScope(projectId);
  if (!scope)
    return (
      <PageBody>
        <DatabaseUnavailableNotice>
          Models become available once setup finishes.
        </DatabaseUnavailableNotice>
      </PageBody>
    );
  const data = await loadModelsPage(scope.project.id);
  return <ModelsCatalog projectId={scope.project.id} now={new Date().toISOString()} data={data} />;
}
