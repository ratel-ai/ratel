import { Page, PageBody } from "@ratel/design-system/page-header";
import { Suspense } from "react";
import { PromptsCatalog } from "@/components/console/catalog/agent-config/ConfigPages";
import { CatalogSkeleton } from "@/components/console/catalog/CatalogSkeleton";
import { NewItemButton } from "@/components/console/catalog/NewItemButton";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
import { catalogCrumbs } from "@/lib/console/crumbs";
import { loadPrompts } from "@/lib/views/agent-config/load";
import { readCatalogScope } from "../reads";

export const metadata = { title: "Prompts" };

type PromptsCatalogPageProps = {
  params: Promise<{ projectId: string }>;
};

/**
 * `/catalogs/prompts`: the project's prompts (ADR-0019).
 *
 * Synchronous: the header (crumb, title, New prompt) draws at once, the table in its Suspense.
 */
export default function PromptsCatalogPage({ params }: PromptsCatalogPageProps) {
  return (
    <Page>
      <ConsoleHeader
        crumbs={catalogCrumbs()}
        title="Prompts"
        actions={<NewItemButton noun="prompt" />}
      />
      <Suspense fallback={<CatalogSkeleton page="prompts" />}>
        {params.then(({ projectId }) => (
          <PromptsBody projectId={projectId} />
        ))}
      </Suspense>
    </Page>
  );
}

async function PromptsBody({ projectId }: { projectId: string }) {
  const scope = await readCatalogScope(projectId);
  if (!scope)
    return (
      <PageBody>
        <DatabaseUnavailableNotice>
          Prompts become available once setup finishes.
        </DatabaseUnavailableNotice>
      </PageBody>
    );
  const prompts = await loadPrompts(scope.project.id);
  return (
    <PromptsCatalog projectId={scope.project.id} now={new Date().toISOString()} prompts={prompts} />
  );
}
