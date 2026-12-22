import { Page } from "@ratel/design-system/page-header";
import { cacheLife } from "next/cache";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { PromptsCatalog } from "@/components/console/catalog/agent-config/ConfigPages";
import { CatalogSkeleton } from "@/components/console/catalog/CatalogSkeleton";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { CLIENT_CACHE_LIFE, clientCacheOn } from "@/lib/console/client-cache";
import { dbConfigured } from "@/lib/platform/db/request";
import { getProjectById } from "@/lib/platform/projects/queries";
import { getSessionContext } from "@/lib/platform/session";
import { loadPrompts } from "@/lib/views/agent-config/load";

/** Partial Prefetching for this page alone: a `<Link prefetch>` to it carries its content. */
export const prefetch = "partial";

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
  const { projectId } = await params;
  if (await clientCacheOn({ projectId })) return <PrivatePromptsCatalog projectId={projectId} />;
  return <ProjectPromptsCatalog projectId={projectId} />;
}

/** The page from a private cache (`clientCache`): a prefetch carries it, the browser reuses it. */
async function PrivatePromptsCatalog({ projectId }: { projectId: string }) {
  "use cache: private";
  cacheLife(CLIENT_CACHE_LIFE);
  return <ProjectPromptsCatalog projectId={projectId} />;
}

async function ProjectPromptsCatalog({ projectId }: { projectId: string }) {
  if (!(await dbConfigured())) {
    return (
      <DatabaseUnavailable title="Prompts">
        Prompts become available once setup finishes.
      </DatabaseUnavailable>
    );
  }
  if (!(await getSessionContext())) notFound();
  // The project layout already checked the reader may see the project (a member of its organization).
  const project = await getProjectById(projectId);
  if (!project) notFound();
  const prompts = await loadPrompts(project.id);
  return (
    <Page>
      <PromptsCatalog projectId={project.id} now={new Date().toISOString()} prompts={prompts} />
    </Page>
  );
}
